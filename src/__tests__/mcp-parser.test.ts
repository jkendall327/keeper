import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { parseMCPResponse } from '../llm/mcp-parser.ts';

describe('MCP parser', () => {
  it('recovers every call and the text around it, even when notes contain code fences', () => {
    const body = fc.array(fc.oneof(
      fc.string(), fc.constantFrom('```', '```js\nlet a = 1;\n```', '```tool_call\n', '"', '\\', '$&', '\n'),
    ), { minLength: 1 }).map(parts => `a${parts.join('')}`);
    const prose = fc.constantFrom('', 'First.', 'Then this:');
    fc.assert(fc.property(fc.array(fc.tuple(prose, body), { minLength: 1, maxLength: 4 }), (calls) => {
      const response = calls.map(([text, note]) =>
        `${text}\n\`\`\`tool_call\n${JSON.stringify({ name: 'create_note', args: { body: note } })}\n\`\`\``).join('\n');
      const result = parseMCPResponse(response);
      expect(result.toolCalls).toEqual(calls.map(([, note]) => ({ name: 'create_note', args: { body: note } })));
      expect(result.text.split(/\s+/).join(' ')).toBe(calls.map(([text]) => text).filter(text => text !== '').join(' '));
    }));
  });

  it('returns empty array and full text when no tool calls', () => {
    // Prove the parser can extract tool calls from valid input
    const withTool = parseMCPResponse('```tool_call\n{"name": "list_notes", "args": {}}\n```');
    expect(withTool.toolCalls[0]?.name).toBe('list_notes');

    // Now verify plain text produces no tool calls
    const response = 'Here is your answer with no tools needed.';
    const result = parseMCPResponse(response);
    expect(result.toolCalls).toEqual([]);
    expect(result.text).toBe('Here is your answer with no tools needed.');
  });

  it('handles malformed JSON gracefully', () => {
    // Prove valid JSON in tool_call blocks gets extracted
    const valid = parseMCPResponse('```tool_call\n{"name": "get_note", "args": {"id": "1"}}\n```');
    expect(valid.toolCalls[0]?.name).toBe('get_note');

    // Malformed JSON should be skipped, not crash
    const response = `Trying something.

\`\`\`tool_call
{not valid json}
\`\`\`

After the bad block.`;
    const result = parseMCPResponse(response);
    expect(result.toolCalls).toEqual([]);
    expect(result.text).toContain('Trying something.');
    expect(result.text).toContain('After the bad block.');
  });

  it('provides empty args when args key is missing', () => {
    const response = `\`\`\`tool_call
{"name": "list_notes"}
\`\`\``;
    const result = parseMCPResponse(response);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('list_notes');
    expect(result.toolCalls[0]?.args).toEqual({});
  });

  it('accepts display_notes tool calls', () => {
    const result = parseMCPResponse('```tool_call\n{"name": "display_notes", "args": {"ids": ["n2", "n1"]}}\n```');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.name).toBe('display_notes');
    expect(result.toolCalls[0]?.args).toEqual({ ids: ['n2', 'n1'] });
  });

  it('skips blocks with an unknown tool name', () => {
    // Valid tool name is accepted
    const valid = parseMCPResponse('```tool_call\n{"name": "list_notes", "args": {}}\n```');
    expect(valid.toolCalls).toHaveLength(1);
    expect(valid.toolCalls[0]?.name).toBe('list_notes');

    // Unknown tool name is rejected
    const response = `\`\`\`tool_call
{"name": "nonexistent_tool", "args": {}}
\`\`\``;
    const result = parseMCPResponse(response);
    expect(result.toolCalls).toHaveLength(0);
  });

  it('rejects the internal delete confirmation action while accepting delete requests', () => {
    const deleteRequest = parseMCPResponse('```tool_call\n{"name": "delete_note", "args": {"id": "note-1"}}\n```');
    expect(deleteRequest.toolCalls).toEqual([
      { name: 'delete_note', args: { id: 'note-1' } },
    ]);

    const internalConfirmation = parseMCPResponse('```tool_call\n{"name": "confirm_delete_note", "args": {"id": "note-1"}}\n```');
    expect(internalConfirmation.toolCalls).toEqual([]);
  });

  it('skips blocks without a name field', () => {
    // Prove valid blocks with name field are extracted
    const valid = parseMCPResponse('```tool_call\n{"name": "list_tags", "args": {}}\n```');
    expect(valid.toolCalls[0]?.name).toBe('list_tags');

    // Block missing the name field should be skipped
    const response = `\`\`\`tool_call
{"args": {"query": "test"}}
\`\`\``;
    const result = parseMCPResponse(response);
    expect(result.toolCalls).toEqual([]);
  });
});
