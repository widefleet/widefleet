import { DurableObject } from "cloudflare:workers";
import type * as Workers from "@cloudflare/workers-types";

// workerd provides these globals; the rest of the control plane compiles with the browser's types.
declare const Response: typeof Workers.Response;

declare const WebSocketPair: typeof Workers.WebSocketPair;

/**
 * The pages that show one topic, such as an app. Each page's server stream holds a hibernating
 * WebSocket here, so the object sleeps until a write publishes a change, and holds no data.
 */
export class ChangeTopic extends DurableObject {
  override fetch(request: Workers.Request) {
    if (request.headers.get("upgrade") !== "websocket")
      return new Response("A change topic accepts WebSockets only", { status: 426 });

    const pair = new WebSocketPair();

    this.ctx.acceptWebSocket(pair[1]);

    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  publish() {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send("changed");
      } catch {
        // The subscriber is gone; its next subscription starts with a refresh.
      }
    }
  }
}
