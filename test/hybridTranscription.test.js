import test from "node:test";
import assert from "node:assert/strict";

import { partitionHybridTranscriptionSegments } from "../src/hybridTranscription.js";

test("混合转写把15块分到本地1路和OpenRouter 3路", () => {
  const segments = Array.from({ length: 15 }, (_, index) => ({ index }));
  const lanes = partitionHybridTranscriptionSegments(segments);

  assert.deepEqual(lanes.local.map((segment) => segment.index), [0, 4, 8, 12]);
  assert.deepEqual(lanes.online.map((segment) => segment.index), [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 14]);
});
