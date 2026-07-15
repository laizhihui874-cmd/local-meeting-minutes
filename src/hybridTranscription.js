export function partitionHybridTranscriptionSegments(segments = []) {
  const local = [];
  const online = [];
  for (const [position, segment] of Array.from(segments).entries()) {
    if (position % 4 === 0) local.push(segment);
    else online.push(segment);
  }
  return { local, online };
}
