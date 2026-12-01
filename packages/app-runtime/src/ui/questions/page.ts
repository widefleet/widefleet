import type { InputResponse, PageAnswer, PageQuestion } from "@platform/contracts";

// Runs on every page of an app, so it only keeps the connection. The dialog loads
// from the runtime when the first question arrives.
const script = document.currentScript;

type Question = Extract<PageQuestion, { type: "question" }>;

type Shown = { id: string; close?: () => void };

type Dialog = {
  open: (
    inputRequests: Question["inputRequests"],
    onanswer: (responses: Record<string, InputResponse>) => void,
  ) => () => void;
};

if (script instanceof HTMLScriptElement) {
  const socketUrl = new URL(script.src.replace(/\.js$/, ""));
  socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
  const address = socketUrl.href;
  const dialogScript = script.src.replace(/\.js$/, "-dialog.js");

  const waiting: Question[] = [];
  let shown: Shown | undefined;
  let dialog: Promise<Dialog> | undefined;
  let socket: WebSocket | undefined;
  let delay = 1000;

  const settle = (id: string) => {
    const index = waiting.findIndex((question) => question.id === id);

    if (index >= 0) waiting.splice(index, 1);

    if (shown?.id === id) {
      shown.close?.();
      shown = undefined;
    }

    show();
  };

  const show = () => {
    const next = waiting[0];

    if (shown || !next) return;
    const current: Shown = { id: next.id };
    shown = current;

    if (!dialog) {
      // SAFETY: The runtime serves this module with the Dialog exports.
      const loading = import(dialogScript) as Promise<Dialog>;
      dialog = loading;
      // The next question tries to load the dialog again.
      void loading.catch(() => {
        if (dialog === loading) dialog = undefined;
      });
    }

    void dialog.then(
      ({ open }) => {
        // The question may have been settled while the dialog loaded.
        if (shown !== current) return;
        current.close = open(next.inputRequests, (inputResponses) => {
          const answer: PageAnswer = { type: "answer", id: next.id, inputResponses };

          // An answer that cannot be sent now is lost; the question then expires.
          if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(answer));
          settle(next.id);
        });
      },
      () => {
        // The question stays queued; the next message shows it once the dialog loads.
        if (shown === current) shown = undefined;
      },
    );
  };

  const connect = () => {
    socket = new WebSocket(address);

    socket.addEventListener("open", () => {
      delay = 1000;
    });

    socket.addEventListener("message", (event) => {
      // SAFETY: Only the runtime writes to this socket, as text in the PageQuestion shape.
      const message = JSON.parse(String(event.data)) as PageQuestion;

      if (message.type === "settled") settle(message.id);
      else if (!waiting.some((question) => question.id === message.id)) {
        waiting.push(message);
        show();
      }
    });

    // Questions still waiting are sent again after reconnecting; the rest were settled meanwhile.
    socket.addEventListener("close", () => {
      waiting.length = 0;
      shown?.close?.();
      shown = undefined;
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    });
  };

  connect();
}
