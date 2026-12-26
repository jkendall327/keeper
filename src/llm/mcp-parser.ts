import { parseToolCall, isToolName, type ToolCall } from "./tools.ts";

/**
 * Parse MCP-formatted tool call blocks from a response string.
 *
 * Expected format in the response text:
 *
 * ```tool_call
 * {"name": "tool_name", "args": {"key": "value"}}
 * ```
 *
 * Returns the extracted tool calls and the remaining text
 * (everything not inside a tool_call block).
 */
export interface ParseResult {
  toolCalls: ToolCall[];
  text: string;
}

const FENCE = "```";
const OPENING_FENCE = /```tool_call\s*\n/g;

/** A note can contain code fences, so the first fence may still be inside the JSON. */
function findClosingFence(response: string, start: number): number {
  const first = response.indexOf(FENCE, start);
  for (let end = first; end !== -1; end = response.indexOf(FENCE, end + 1)) {
    try {
      JSON.parse(response.slice(start, end));
      return end;
    } catch {
      // Keep looking for the fence that completes the JSON.
    }
  }
  return first;
}

function tryParseToolCall(jsonStr: string): ToolCall | null {
  try {
    const parsed: unknown = JSON.parse(jsonStr.trim());
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "name" in parsed &&
      typeof (parsed as Record<string, unknown>)["name"] === "string"
    ) {
      const obj = parsed as Record<string, unknown>;
      const name = obj["name"] as string;
      if (!isToolName(name)) {
        console.warn("Unknown tool name in tool call:", name);
        return null;
      }
      const toolCall = parseToolCall(name, obj["args"] ?? {});
      if (toolCall === null) {
        console.warn("Invalid args for tool call:", name);
        return null;
      }
      return toolCall;
    }
    return null;
  } catch (err: unknown) {
    console.warn("Failed to parse tool call JSON:", err);
    return null;
  }
}

export function parseMCPResponse(response: string): ParseResult {
  const toolCalls: ToolCall[] = [];
  let text = "";
  let position = 0;

  for (;;) {
    OPENING_FENCE.lastIndex = position;
    const opening = OPENING_FENCE.exec(response);
    if (opening === null) break;
    const start = OPENING_FENCE.lastIndex;
    const end = findClosingFence(response, start);
    if (end === -1) break;
    const toolCall = tryParseToolCall(response.slice(start, end));
    if (toolCall !== null) toolCalls.push(toolCall);
    text += response.slice(position, opening.index);
    position = end + FENCE.length;
  }

  return { toolCalls, text: (text + response.slice(position)).trim() };
}
