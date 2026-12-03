import { randomBytes } from "node:crypto";

/** A fresh, unguessable value for the webview's script `nonce`: 128 bits from the
 *  OS CSPRNG, base64. Must be new for every page load. */
export function makeNonce(): string {
  return randomBytes(16).toString("base64");
}

/** Content-Security-Policy of the webview. Production allows no network from the
 *  webview (`default-src 'none'`, no `connect-src`): everything it shows arrives
 *  from the extension host over the message bridge. `dev` only adds the outbound
 *  access react-grab needs. */
export function webviewCsp(cspSource: string, nonce: string, dev: boolean): string {
  return [
    "default-src 'none'",
    `img-src ${cspSource} https: data:`,
    `style-src ${cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `font-src ${cspSource}`,
    ...(dev ? ["connect-src https: http://localhost:* http://127.0.0.1:*"] : []),
  ].join("; ");
}
