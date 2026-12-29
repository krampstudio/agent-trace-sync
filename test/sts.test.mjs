import assert from "node:assert/strict";
import test from "node:test";

import {
  convertAntigravityJsonlToSts,
  convertOpenCodeJsonToSts,
} from "../src/sts.mjs";

test("convertAntigravityJsonlToSts produces valid HF STS-Format with linked tool calls", () => {
  const input = [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: "2026-12-29T09:18:01Z",
      content: "<USER_REQUEST>\nCheck the README\n</USER_REQUEST>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-29T09:18:02Z",
      model: "gemini-4-neon-high",
      thinking: "I should read the README first.",
      tool_calls: [
        { name: "read_file", args: { Path: "/tmp/README.md" } },
        { name: "run_command", args: { CommandLine: '"ls -la"' } },
      ],
    },
    {
      step_index: 2,
      source: "MODEL",
      type: "GENERIC",
      created_at: "2026-12-29T09:18:03Z",
      content: "# Hello",
    },
    {
      step_index: 3,
      source: "MODEL",
      type: "GENERIC",
      created_at: "2026-12-29T09:18:04Z",
      content: "",
      error: "permission denied",
    },
    {
      step_index: 4,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      created_at: "2026-12-29T09:18:05Z",
      content: "Task completed.",
    },
    {
      step_index: 5,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-29T09:18:06Z",
      model: "gemini-4-neon-high",
      content: "Done reading the README.",
    },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n");

  const out = convertAntigravityJsonlToSts(input, {
    sessionId: "conv-42",
    title: "check-the-readme",
    startedAt: "2026-12-29T09:18:01Z",
    cwd: "/tmp",
  });

  const records = out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

  assert.equal(records.length, 7);

  // Line 1: Session header
  assert.equal(records[0].type, "session");
  assert.equal(records[0].harness, "antigravity");
  assert.equal(records[0].id, "conv-42");
  assert.equal(records[0].name, "check-the-readme");

  // Line 2: User message (USER_REQUEST wrapper stripped)
  assert.equal(records[1].type, "message");
  assert.equal(records[1].message.role, "user");
  assert.equal(records[1].message.content, "Check the README");

  // Line 3: Assistant reasoning + 2 tool calls
  assert.equal(records[2].message.role, "assistant");
  assert.equal(records[2].message.reasoningContent, "I should read the README first.");
  assert.equal(records[2].message.model, "gemini-4-neon-high");
  assert.equal(records[2].message.toolCalls.length, 2);
  assert.equal(records[2].message.toolCalls[0].function.name, "read_file");
  assert.deepEqual(
    JSON.parse(records[2].message.toolCalls[0].function.arguments),
    { Path: "/tmp/README.md" }
  );
  // Double-encoded string arg from compact transcript is cleanly unwrapped
  assert.deepEqual(
    JSON.parse(records[2].message.toolCalls[1].function.arguments),
    { CommandLine: "ls -la" }
  );

  // Lines 4 & 5: Tool outputs matched sequentially by toolCallId
  assert.equal(records[3].message.role, "tool");
  assert.equal(records[3].message.toolCallId, records[2].message.toolCalls[0].id);
  assert.equal(records[3].message.content, "# Hello");

  assert.equal(records[4].message.role, "tool");
  assert.equal(records[4].message.toolCallId, records[2].message.toolCalls[1].id);
  assert.equal(records[4].message.content, "[error: permission denied]");

  // Line 6: System message
  assert.equal(records[5].message.role, "system");
  assert.equal(records[5].message.content, "Task completed.");

  // Line 7: Final assistant reply
  assert.equal(records[6].message.role, "assistant");
  assert.equal(records[6].message.content, "Done reading the README.");
});

test("convertOpenCodeJsonToSts converts OpenCode export JSON to HF STS-Format", () => {
  const ocExport = {
    info: {
      id: "ses_abc",
      title: "Fix flaky test",
      directory: "/Users/alice/dev/moon-landing",
      time: { created: 1798535881000 },
    },
    messages: [
      {
        info: { role: "user", time: { created: 1798535881000 } },
        parts: [{ type: "text", text: "Please fix the flaky auth test" }],
      },
      {
        info: {
          role: "assistant",
          modelID: "claude-sonnet-4-5",
          time: { created: 1798535882000 },
        },
        parts: [
          { type: "reasoning", text: "Let's inspect auth.test.ts" },
          {
            type: "tool",
            callID: "call_1",
            tool: "read",
            state: {
              input: { filePath: "auth.test.ts" },
              output: "test('auth', ...)",
              time: { end: 1798535883000 },
            },
          },
          { type: "text", text: "I found the race condition." },
        ],
      },
    ],
  };

  const out = convertOpenCodeJsonToSts(ocExport);
  const records = out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

  assert.equal(records.length, 4);
  assert.equal(records[0].type, "session");
  assert.equal(records[0].harness, "open-code");
  assert.equal(records[0].id, "ses_abc");
  assert.equal(records[0].name, "Fix flaky test");

  assert.equal(records[1].message.role, "user");
  assert.equal(records[1].message.content, "Please fix the flaky auth test");

  assert.equal(records[2].message.role, "assistant");
  assert.equal(records[2].message.reasoningContent, "Let's inspect auth.test.ts");
  assert.equal(records[2].message.content, "I found the race condition.");
  assert.equal(records[2].message.model, "claude-sonnet-4-5");
  assert.equal(records[2].message.toolCalls[0].id, "call_1");
  assert.equal(records[2].message.toolCalls[0].function.name, "read");

  assert.equal(records[3].message.role, "tool");
  assert.equal(records[3].message.toolCallId, "call_1");
  assert.equal(records[3].message.content, "test('auth', ...)");
});
