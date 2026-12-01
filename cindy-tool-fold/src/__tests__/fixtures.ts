import type { Json, WireFormat } from '../wire.js';

export const FORMATS: readonly WireFormat[] = ['anthropic', 'responses', 'chat', 'gemini'];

export interface Spec {
  id: string;
  name: string;
  /** Serialised arguments. */
  args: string;
  result: string;
}

export const repeat = (char: string, chars: number): string => char.repeat(chars);

/** 40 trips, one call each, each worth dropping: long arguments and a long result. */
export function trips(count = 40): Spec[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `call-${index}`,
    name: ['bash', 'read', 'edit'][index % 3]!,
    args: JSON.stringify({ cmd: repeat('a', 450), n: index }),
    result: repeat('r', 2000),
  }));
}

const IMAGE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };

/** The same round-trips in each provider's request shape: one call per assistant turn, then its result. */
export function requestFor(format: WireFormat, specs: readonly Spec[], image = false): Json {
  const result = (spec: Spec): unknown => {
    if (!image) return spec.result;
    switch (format) {
      case 'anthropic':
        return [{ type: 'image', source: IMAGE.source }, { type: 'text', text: spec.result }];
      case 'responses':
        return [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' }];
      case 'chat':
        return [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }];
      case 'gemini':
        return { parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] };
    }
  };
  switch (format) {
    case 'anthropic': {
      const messages: Json[] = [{ role: 'user', content: [{ type: 'text', text: 'go' }] }];
      specs.forEach((spec) => {
        messages.push({ role: 'assistant', content: [{ id: spec.id, type: 'tool_use', name: spec.name, input: JSON.parse(spec.args) }] });
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: spec.id, content: result(spec) }] });
      });
      return { model: 'm', max_tokens: 10, messages: [...messages, { role: 'assistant', content: [{ type: 'text', text: 'done?' }] }] };
    }
    case 'responses': {
      const input: Json[] = [{ role: 'user', content: 'go' }];
      for (const spec of specs) {
        input.push({ type: 'function_call', call_id: spec.id, name: spec.name, arguments: spec.args });
        input.push({ type: 'function_call_output', call_id: spec.id, output: result(spec) });
      }
      input.push({ role: 'assistant', content: 'done?' });
      return { model: 'm', input };
    }
    case 'chat': {
      const messages: Json[] = [{ role: 'user', content: 'go' }];
      for (const spec of specs) {
        messages.push({
          role: 'assistant',
          content: null,
          tool_calls: [{ id: spec.id, type: 'function', function: { name: spec.name, arguments: spec.args } }],
        });
        messages.push({ role: 'tool', tool_call_id: spec.id, content: result(spec) });
      }
      messages.push({ role: 'assistant', content: 'done?' });
      return { model: 'm', messages };
    }
    case 'gemini': {
      const contents: Json[] = [{ role: 'user', parts: [{ text: 'go' }] }];
      specs.forEach((spec) => {
        contents.push({ role: 'model', parts: [{ functionCall: { id: spec.id, name: spec.name, args: JSON.parse(spec.args) } }] });
        const body = result(spec);
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: spec.id,
                name: spec.name,
                response: image && format === 'gemini' ? body : { output: spec.result },
              },
            },
          ],
        });
      });
      contents.push({ role: 'model', parts: [{ text: 'done?' }] });
      return { generationConfig: {}, contents };
    }
  }
}

/** One entry per block the model reads: `A:` for what the assistant wrote, `U:` for what it received. */
export function visible(format: WireFormat, request: Json): string[] {
  const out: string[] = [];
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (!Array.isArray(value)) return '';
    return value
      .map((block) => (block && typeof block === 'object' ? (typeof block.text === 'string' ? block.text : Object.values(block).join('\u0001')) : String(block)))
      .join('\u0002');
  };
  const call = (name: unknown, args: unknown): string => `A:${String(name)} ${typeof args === 'string' ? args : JSON.stringify(args)}`;
  switch (format) {
    case 'anthropic':
      for (const message of request.messages as Json[]) {
        for (const block of message.content as Json[]) {
          if (block.type === 'tool_use') out.push(call(block.name, block.input));
          else if (block.type === 'tool_result') out.push(`U:${text(block.content)}`);
          else out.push(`${message.role === 'user' ? 'U' : 'A'}:${block.text}`);
        }
      }
      break;
    case 'responses':
      for (const item of request.input as Json[]) {
        if (item.type === 'function_call') out.push(call(item.name, item.arguments));
        else if (item.type === 'function_call_output') out.push(`U:${text(item.output)}`);
        else out.push(`${item.role === 'user' ? 'U' : 'A'}:${text(item.content)}`);
      }
      break;
    case 'chat':
      for (const message of request.messages as Json[]) {
        if (message.tool_calls) {
          for (const tool of message.tool_calls as Json[]) {
            const fn = tool.function as { name: unknown; arguments: unknown };
            out.push(call(fn.name, fn.arguments));
          }
        }
        if (message.role === 'tool') {
          out.push(`U:${text(message.content)}`);
        } else if (typeof message.content === 'string' && message.content !== '') {
          out.push(`${message.role === 'user' ? 'U' : 'A'}:${message.content}`);
        }
      }
      break;
    case 'gemini':
      for (const content of request.contents as Json[]) {
        for (const part of content.parts as Json[]) {
          if (part.functionCall) {
            const fc = part.functionCall as { name: unknown; args: unknown };
            out.push(call(fc.name, fc.args));
          } else if (part.functionResponse) out.push(`U:${textOf((part.functionResponse as { response: unknown }).response)}`);
          else out.push(`${content.role === 'user' ? 'U' : 'A'}:${part.text}`);
        }
      }
      break;
  }
  return out;
}

function textOf(response: unknown): unknown {
  if (response && typeof response === 'object' && !Array.isArray(response) && 'output' in response) {
    return (response as { output: unknown }).output;
  }
  return response;
}
