const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("LatestFrameBuffer drains only the newest tick after an in-flight render", {
  skip: process.platform !== "darwin"
}, () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "tempus-frame-buffer-"));
  const harness = path.join(work, "main.swift");
  const binary = path.join(work, "frame-buffer-check");
  fs.writeFileSync(harness, `
var started: [Int] = []
var completions: [() -> Void] = []
let buffer = LatestFrameBuffer<Int> { value, completion in
    started.append(value)
    completions.append(completion)
}

buffer.submit(10)
buffer.submit(20)
buffer.submit(30)
precondition(started == [10])
precondition(buffer.pendingCount == 1)
precondition(buffer.replacedCount == 1)

completions.removeFirst()()
precondition(started == [10, 30])
precondition(buffer.pendingCount == 0)

buffer.submit(40)
buffer.submit(50)
buffer.submit(60)
precondition(buffer.pendingCount == 1)
precondition(buffer.replacedCount == 3)
completions.removeFirst()()
precondition(started == [10, 30, 60])

buffer.cancel()
buffer.submit(70)
completions.removeFirst()()
precondition(started == [10, 30, 60])
print("started=\\(started) submitted=\\(buffer.submittedCount) replaced=\\(buffer.replacedCount)")
`);
  const source = path.join(__dirname, "..", "macos", "LatestFrameBuffer.swift");
  const compile = spawnSync("swiftc", [source, harness, "-o", binary], { encoding: "utf8" });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync(binary, [], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /started=\[10, 30, 60\] submitted=6 replaced=3/);
  fs.rmSync(work, { recursive: true, force: true });
});
