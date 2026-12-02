import { memo } from "react";
import { type Card, type CardStatus, elapsed } from "../state.ts";

const COLUMNS: readonly { status: CardStatus; title: string }[] = [
  { status: "waiting", title: "Waiting" },
  { status: "running", title: "Running" },
  { status: "done", title: "Done" },
];
/** Done cards rendered; older ones stay in state. */
const MAX_DONE = 200;

/** One card per message, in the column of its status; the board only mirrors the run, so cards are plain buttons. */
export const TaskBoard = memo(function TaskBoard({
  cards,
  onSelect,
}: {
  cards: readonly Card[];
  onSelect: (id: number) => void;
}) {
  if (cards.length === 0) return <p className="muted">No messages yet</p>;
  const columns: Record<CardStatus, Card[]> = {
    waiting: [],
    running: [],
    done: [],
  };
  for (const card of cards) columns[card.status].push(card);
  // Waiting and Running keep queue order; Done lists the latest completion first.
  columns.done.sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
  return (
    <div className="board">
      {COLUMNS.map(({ status, title }) => {
        const all = columns[status];
        const shown = status === "done" ? all.slice(0, MAX_DONE) : all;
        return (
          <section key={status} className="board-column" aria-label={title}>
            <h3>
              {title} <span className="muted">{all.length}</span>
            </h3>
            <div className="board-cards">
              {shown.map((card) => {
                const at = card.endedAt ?? card.startedAt ?? card.queuedAt;
                return (
                  <button
                    key={card.id}
                    type="button"
                    className={`card ${card.failed ? "failed" : card.status}`}
                    data-card-id={card.id}
                    aria-haspopup="dialog"
                    onClick={() => onSelect(card.id)}
                  >
                    <span className="card-head">
                      <b>{card.edge}</b>
                      <time dateTime={at}>
                        {at?.slice(11, 19)}
                        {card.startedAt !== undefined &&
                          card.endedAt !== undefined &&
                          ` · ${elapsed(card.startedAt, card.endedAt)}`}
                        {card.failed && " · failed"}
                      </time>
                    </span>
                    <span className="card-route">
                      {card.from ?? "?"} → {card.to}
                    </span>
                    <span className="card-summary">{card.summary}</span>
                  </button>
                );
              })}
              {all.length > shown.length && (
                <p className="muted">
                  {all.length - shown.length} older not shown
                </p>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
});
