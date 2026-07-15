#!/usr/bin/env python3
import argparse
import json
import os
import re
import sys


def main():
    parser = argparse.ArgumentParser(description="Run local NVIDIA NeMo Sortformer diarization.")
    parser.add_argument("--audio", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--speaker-count", type=int, default=0)
    args = parser.parse_args()

    try:
        import torch
        from nemo.collections.asr.models import SortformerEncLabelModel
    except Exception as exc:
        raise RuntimeError(
            "缺少 NVIDIA NeMo ASR 依赖。请参考 scripts/diarization/requirements-nemo.txt 安装。"
        ) from exc

    model_name = os.getenv("NEMO_SORTFORMER_MODEL", "nvidia/diar_sortformer_4spk-v1")
    if os.path.exists(model_name):
        device = "cuda" if torch.cuda.is_available() else "cpu"
        diar_model = SortformerEncLabelModel.restore_from(
            restore_path=model_name,
            map_location=device,
            strict=False,
        )
    else:
        diar_model = SortformerEncLabelModel.from_pretrained(model_name)

    diar_model.eval()
    if torch.cuda.is_available():
        diar_model = diar_model.to("cuda")

    predicted = diar_model.diarize(audio=args.audio, batch_size=1)
    segments = normalize_predicted_segments(predicted)

    write_output(
        args.output,
        {
            "provider": "nemo-local",
            "model": model_name,
            "segments": segments,
        },
    )


def normalize_predicted_segments(value):
    rows = []
    collect_rows(value, rows)
    segments = []
    for row in rows:
        parsed = parse_row(row)
        if parsed:
            segments.append(parsed)
    return sorted(segments, key=lambda item: item["start"])


def collect_rows(value, rows):
    if value is None:
        return
    if isinstance(value, str):
        rows.append(value)
        return
    if isinstance(value, dict):
        rows.append(value)
        return
    if isinstance(value, (list, tuple)):
        if len(value) >= 3 and all(is_scalar(item) for item in value[:3]):
            rows.append(value)
            return
        for item in value:
            collect_rows(item, rows)


def parse_row(row):
    if isinstance(row, dict):
        start = row.get("start", row.get("begin", row.get("begin_seconds")))
        end = row.get("end", row.get("end_seconds"))
        speaker = row.get("speaker", row.get("speaker_index", row.get("label", "0")))
        return build_segment(start, end, speaker)

    if isinstance(row, (list, tuple)):
        return build_segment(row[0], row[1], row[2])

    text = str(row).strip()
    numbers = re.findall(r"[-+]?\d*\.?\d+", text)
    if len(numbers) < 2:
        return None
    speaker_match = re.search(r"(SPEAKER[_-]?\d+|speaker[_-]?\d+|\bspk[_-]?\d+\b|\b\d+\b)$", text, re.I)
    speaker = speaker_match.group(1) if speaker_match else "0"
    return build_segment(numbers[0], numbers[1], speaker)


def build_segment(start, end, speaker):
    try:
        start_value = float(start)
        end_value = float(end)
    except Exception:
        return None
    if end_value <= start_value:
        return None
    speaker_text = str(speaker)
    return {
        "start": start_value,
        "end": end_value,
        "speaker": speaker_text,
        "rawSpeaker": speaker_text,
    }


def is_scalar(value):
    return isinstance(value, (str, int, float))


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
