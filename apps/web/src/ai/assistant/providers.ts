import type { Connection } from '../settings.ts';
import { OpenAiProvider } from './openai.ts';
import type { ChatProvider } from './types.ts';

/** Anthropic SDK 较大，用到时才载入 */
export async function createProvider(c: Connection): Promise<ChatProvider> {
  return c.kind === 'anthropic' ? new (await import('./anthropic.ts')).AnthropicProvider(c) : new OpenAiProvider(c);
}
