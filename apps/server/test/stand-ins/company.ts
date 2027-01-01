/**
 * A made-up company that answers the way most of them do (OpenAI's format). It repeats what it was
 * asked, and asks for a tool when the question mentions one. `got` is everything that reached it.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Got {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export async function company() {
  const got: Got[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    got.push({ url: req.url!, headers: req.headers, body });
    if (req.url!.endsWith('/models')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'big' }, { id: 'small' }] }));
    const last = body.messages.at(-1);
    const tool = last.role === 'user' && body.tools?.find((t: any) => last.content.includes('use a tool'))?.function.name;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const say = (delta: object, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    if (tool) {
      // In pieces, as they come in real life.
      say({ tool_calls: [{ index: 0, id: 'call_1', function: { name: tool, arguments: '{"pa' } }] });
      say({ tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }] }, 'tool_calls');
    } else {
      say({ content: 'You said: ' });
      say({ content: last.content }, 'stop');
    }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    got,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => {
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    },
  };
}
