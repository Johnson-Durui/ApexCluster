// Vendors by the name people know them by. The ids are the ones of the model registry; model names stay there.
import type { DriverCapability } from './chat-api';

export const VENDORS: Readonly<Record<string, string>> = { anthropic: 'Claude', openai: 'GPT', google: 'Gemini', xai: 'Grok', deepseek: 'DeepSeek', meta: 'Muse' };

export const vendorName = (provider: string): string => VENDORS[provider.toLowerCase()] ?? provider;

/** Everyone who can work right now, each vendor once. */
export function readyVendors(capabilities: DriverCapability[]): string[] {
  return [...new Set(capabilities.filter(item => item.available && item.provider).map(item => vendorName(item.provider!)))];
}
