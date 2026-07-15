#!/usr/bin/env python3
import argparse
import inspect
import json
import os
import sys
import time
from pathlib import Path

import yaml


def main():
    parser = argparse.ArgumentParser(description="Run local pyannote speaker diarization.")
    parser.add_argument("--audio", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--speaker-count", type=int, default=0)
    parser.add_argument("--min-speakers", type=int, default=0)
    parser.add_argument("--max-speakers", type=int, default=0)
    parser.add_argument("--device", choices=["auto", "cuda", "mps", "cpu"], default="auto")
    args = parser.parse_args()

    try:
        patch_huggingface_hub_auth_compat()
        import torch
        patch_torch_load_compat(torch)
        from pyannote.audio import Pipeline
    except Exception as exc:
        raise RuntimeError(
            "缺少 pyannote.audio 依赖。请参考 scripts/diarization/requirements-pyannote.txt 安装。"
        ) from exc

    model_name = os.getenv("PYANNOTE_MODEL", "pyannote/speaker-diarization-community-1")
    model_source = resolve_local_pipeline(model_name, args.output)
    token = (
        os.getenv("PYANNOTE_AUTH_TOKEN")
        or os.getenv("HF_TOKEN")
        or os.getenv("HUGGINGFACE_TOKEN")
        or None
    )

    kwargs = {}
    if args.speaker_count > 0:
        kwargs["num_speakers"] = args.speaker_count
    else:
        if args.min_speakers > 0:
            kwargs["min_speakers"] = args.min_speakers
        if args.max_speakers > 0:
            kwargs["max_speakers"] = args.max_speakers

    emit({
        "type": "status",
        "phase": "loading_model",
        "message": "正在加载 pyannote 模型。",
        "model": model_name,
    })

    try:
        load_kwargs = pipeline_auth_kwargs(Pipeline.from_pretrained, token)
        cache_dir = os.getenv("PYANNOTE_CACHE")
        if cache_dir:
            load_kwargs["cache_dir"] = cache_dir
        pipeline = Pipeline.from_pretrained(
            model_source,
            **load_kwargs,
        )
    except Exception as exc:
        message = model_load_error_message(model_name, exc)
        emit({
            "type": "model_error",
            "phase": "loading_model_failed",
            "message": message,
            "model": model_name,
        })
        raise RuntimeError(message) from exc

    if pipeline is None:
        raise RuntimeError(
            f"无法加载 pyannote 模型 {model_name}，请检查模型名称、网络和 Hugging Face 权限。"
        )

    last_error = None
    for device_name in choose_devices(torch, args.device):
        try:
            emit({
                "type": "device",
                "phase": "selecting_device",
                "device": device_name,
                "message": f"尝试使用 {device_name} 运行说话人分离。",
            })
            pipeline.to(torch.device(device_name))

            emit({
                "type": "status",
                "phase": "running_pipeline",
                "device": device_name,
                "message": "正在分析整段录音的说话人。",
            })
            output = pipeline(args.audio, hook=JsonProgressHook(), **kwargs)
            break
        except Exception as exc:
            last_error = exc
            emit({
                "type": "device_error",
                "phase": "device_failed",
                "device": device_name,
                "message": str(exc),
            })
            if args.device != "auto":
                raise
    else:
        raise RuntimeError(f"说话人分离运行失败：{last_error}") from last_error

    emit({
        "type": "status",
        "phase": "writing_output",
        "message": "正在写入说话人时间轴。",
    })
    regular = getattr(output, "speaker_diarization", output)
    exclusive = getattr(output, "exclusive_speaker_diarization", None)
    regular_segments = annotation_segments(regular)
    exclusive_segments = annotation_segments(exclusive) if exclusive is not None else []

    write_output(
        args.output,
        {
            "provider": "pyannote-local",
            "model": model_name,
            "segments": regular_segments,
            "regularSegments": regular_segments,
            "exclusiveSegments": exclusive_segments,
        },
    )
    emit({
        "type": "complete",
        "phase": "done",
        "message": "说话人分离完成。",
        "segments": len(regular_segments),
    })


def resolve_local_pipeline(model_name, output_path):
    """Build a local pipeline config whose dependencies are local files."""
    model_path = Path(model_name).expanduser()
    if not model_path.is_dir():
        if os.getenv("PYANNOTE_OFFLINE") == "1":
            raise RuntimeError(f"离线模式下只允许使用本地 pyannote 模型目录：{model_name}")
        return model_name

    model_root = Path(os.getenv("PYANNOTE_MODEL_ROOT", model_path.parent)).expanduser().resolve()
    segmentation = model_root / "segmentation-3.0" / "pytorch_model.bin"
    embedding = model_root / "wespeaker-voxceleb-resnet34-LM" / "pytorch_model.bin"
    source_config = model_path / "config.yaml"
    missing = [str(path) for path in (source_config, segmentation, embedding) if not path.is_file()]
    if missing:
        raise RuntimeError("本地 pyannote 模型文件不完整：" + "，".join(missing))

    with source_config.open("r", encoding="utf-8") as stream:
        config = yaml.safe_load(stream)
    params = config.setdefault("pipeline", {}).setdefault("params", {})
    params["segmentation"] = {"checkpoint": str(segmentation)}
    params["embedding"] = {"checkpoint": str(embedding)}

    local_config = Path(output_path).parent / "pipeline.local.yaml"
    with local_config.open("w", encoding="utf-8") as stream:
        yaml.safe_dump(config, stream, allow_unicode=True, sort_keys=False)
    return str(local_config)


def annotation_segments(annotation):
    if annotation is None:
        return []
    rows = []
    if hasattr(annotation, "itertracks"):
        iterator = ((turn, speaker) for turn, _, speaker in annotation.itertracks(yield_label=True))
    else:
        iterator = []
        for item in annotation:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                iterator.append((item[0], item[-1]))
    for turn, speaker in iterator:
        rows.append({
            "start": float(turn.start),
            "end": float(turn.end),
            "speaker": str(speaker),
            "rawSpeaker": str(speaker),
        })
    return rows


def pipeline_auth_kwargs(from_pretrained, token):
    if not token:
        return {}
    parameters = inspect.signature(from_pretrained).parameters
    if "token" in parameters:
        return {"token": token}
    if "use_auth_token" in parameters:
        return {"use_auth_token": token}
    return {}


def patch_huggingface_hub_auth_compat():
    import huggingface_hub

    hf_hub_download = huggingface_hub.hf_hub_download
    if "use_auth_token" in inspect.signature(hf_hub_download).parameters:
        return

    def compatible_hf_hub_download(*args, token=None, use_auth_token=None, **kwargs):
        return hf_hub_download(
            *args,
            token=token if token is not None else use_auth_token,
            **kwargs,
        )

    huggingface_hub.hf_hub_download = compatible_hf_hub_download


def patch_torch_load_compat(torch):
    """Allow trusted pyannote 3.x checkpoints with PyTorch 2.6+."""
    original_load = torch.load

    def compatible_load(*args, **kwargs):
        kwargs["weights_only"] = False
        return original_load(*args, **kwargs)

    torch.load = compatible_load


def model_load_error_message(model_name, error):
    message = str(error)
    lowered = message.lower()
    if Path(model_name).expanduser().exists():
        return f"加载本地 pyannote 模型失败：{message}"
    if (
        "gatedrepoerror" in error.__class__.__name__.lower()
        or "gated repo" in lowered
        or "not in the authorized list" in lowered
        or ("403" in lowered and "huggingface.co" in lowered)
    ):
        return (
            f"没有 {model_name} 的 Hugging Face 访问权限。请先登录模型页面同意访问条款，"
            "确认当前 Token 具有读取权限，再重启程序后重试说话人分离。"
        )
    if not os.getenv("PYANNOTE_AUTH_TOKEN") and not os.getenv("HF_TOKEN") and not os.getenv("HUGGINGFACE_TOKEN"):
        return (
            f"加载 pyannote 模型 {model_name} 失败，且没有检测到 Hugging Face Token。"
            "请在 .env 中配置 PYANNOTE_AUTH_TOKEN 后重启程序。"
        )
    return f"加载 pyannote 模型 {model_name} 失败：{message}"


class JsonProgressHook:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        return None

    def __call__(
        self,
        step_name,
        step_artifact,
        file=None,
        total=None,
        completed=None,
    ):
        payload = {
            "type": "progress",
            "phase": normalize_step(step_name),
            "step": str(step_name),
        }
        if total is not None:
            payload["total"] = int(total)
        if completed is not None:
            payload["completed"] = int(completed)
        emit(payload)


def choose_devices(torch, requested):
    if requested == "cuda":
        return ["cuda"] if torch.cuda.is_available() else ["cpu"]
    if requested == "mps":
        mps = getattr(torch.backends, "mps", None)
        return ["mps"] if mps is not None and mps.is_available() else ["cpu"]
    if requested == "cpu":
        return ["cpu"]

    devices = []
    if torch.cuda.is_available():
        devices.append("cuda")
    mps = getattr(torch.backends, "mps", None)
    if mps is not None and mps.is_available():
        devices.append("mps")
    devices.append("cpu")
    return devices


def normalize_step(step_name):
    value = str(step_name or "").lower()
    if "segment" in value:
        return "speech_activity"
    if "embedding" in value:
        return "speaker_embedding"
    if "cluster" in value:
        return "clustering"
    return value or "running_pipeline"


def emit(payload):
    payload.setdefault("at", time.time())
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def write_output(path, payload):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as file:
        json.dump(payload, file, ensure_ascii=False, indent=2)
        file.write("\n")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        raise
