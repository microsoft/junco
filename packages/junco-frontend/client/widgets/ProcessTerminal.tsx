import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { unseen } from "../state.ts";

export function ProcessTerminal({
  output,
  received,
}: {
  output: string;
  received: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const shown = useRef<{ terminal: Terminal; written: number } | null>(null);
  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const terminal = new Terminal({
      convertEol: true,
      disableStdin: true,
      scrollback: 10_000,
      fontSize: 12,
      fontFamily: "ui-monospace, monospace",
      theme: { background: "#141317", foreground: "#e6e1e5" },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(element);
    const resize = new ResizeObserver(() => fit.fit());
    resize.observe(element);
    shown.current = { terminal, written: 0 };
    return () => {
      resize.disconnect();
      terminal.dispose();
      shown.current = null;
    };
  }, []);
  useEffect(() => {
    const current = shown.current;
    if (current === null) return;
    const { clear, text } = unseen(output, received, current.written);
    if (clear) current.terminal.reset();
    if (text) current.terminal.write(text);
    current.written = received;
  }, [output, received]);
  return <div className="process-terminal" ref={host} />;
}
