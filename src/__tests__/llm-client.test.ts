import { afterEach, expect, it } from 'vitest';
import { clearApiKey, getApiKey, getLLMClient, isLLMConfigured, setApiKey } from '../llm/client.ts';

afterEach(clearApiKey);

it('offers a client only while a usable key is stored', () => {
  expect(getLLMClient()).toBeNull();
  setApiKey('sk-or-test-123');
  expect(getApiKey()).toBe('sk-or-test-123');
  expect(isLLMConfigured()).toBe(true);
  expect(getLLMClient()?.getModel()).toBe('google/gemini-3-flash-preview');
  setApiKey('   ');
  expect(isLLMConfigured()).toBe(false);
  expect(getLLMClient()).toBeNull();
  clearApiKey();
  expect(getApiKey()).toBeNull();
});

it('keeps the chosen model until the key changes', () => {
  setApiKey('sk-or-first');
  getLLMClient()?.setModel('openai/gpt-4o');
  expect(getLLMClient()?.getModel()).toBe('openai/gpt-4o');
  setApiKey('sk-or-second');
  expect(getLLMClient()?.getModel()).toBe('google/gemini-3-flash-preview');
});
