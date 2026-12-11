import { useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
type Request = {
  id: number;
  message: string;
  value?: string;
  resolve: (v: string | null) => void;
};
let request: Request | null = null;
let sequence = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
function open(message: string, value?: string): Promise<string | null> {
  if (request) request.resolve(null);
  return new Promise((resolve) => {
    request = { id: ++sequence, message, value, resolve };
    emit();
  });
}
export const ask = (message: string, value = "") => open(message, value);
export const confirmAction = async (message: string) =>
  (await open(message)) !== null;
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
function finish(value: string | null) {
  const current = request;
  request = null;
  emit();
  current?.resolve(value);
}
function DialogForm({ item }: { item: Request }) {
  const [value, setValue] = useState(item.value || "");
  return (
    <div
      className="modal-overlay"
      onKeyDown={(e) => {
        if (e.key === "Escape") finish(null);
      }}
    >
      <form
        className="modal prompt-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-title"
        onSubmit={(e) => {
          e.preventDefault();
          finish(item.value === undefined ? "yes" : value);
        }}
      >
        <header>
          <h2 id="prompt-title">{item.message}</h2>
          <button
            type="button"
            aria-label="关闭对话框"
            onClick={() => finish(null)}
          >
            <X />
          </button>
        </header>
        {item.value !== undefined && (
          <input
            autoFocus
            aria-label={item.message}
            value={value}
            maxLength={2048}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <div className="prompt-actions">
          <button type="button" onClick={() => finish(null)}>
            取消
          </button>
          <button
            className="primary"
            autoFocus={item.value === undefined}
            type="submit"
          >
            确定
          </button>
        </div>
      </form>
    </div>
  );
}
export function Dialogs() {
  const current = useSyncExternalStore(subscribe, () => request);
  return current ? <DialogForm key={current.id} item={current} /> : null;
}
