import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Info,
  X,
} from "lucide-react";
import { NotificationContext } from "./NotificationContext";
import "./NotificationProvider.css";

const icons = {
  success: CheckCircle2,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
};

export function NotificationProvider({ children }) {
  const [notifications, setNotifications] = useState([]);
  const [confirmation, setConfirmation] = useState(null);

  const resolverRef = useRef(null);
  const nextId = useRef(0);
  const timersRef = useRef(new Map());
  const dialogRef = useRef(null);
  const cancelButtonRef = useRef(null);
  const previousFocusRef = useRef(null);

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);

    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }

    setNotifications((current) =>
      current.filter((item) => item.id !== id)
    );
  }, []);

  const notify = useCallback(({
    type = "info",
    title,
    message,
    duration = 6500,
  }) => {
    const id = ++nextId.current;

    setNotifications((current) => [
      ...current,
      { id, type, title, message, duration },
    ]);

    return id;
  }, []);

  const confirmAction = useCallback(({
    title = "Confirm action",
    message,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    danger = false,
  }) => {
    if (resolverRef.current) {
      resolverRef.current(false);
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    return new Promise((resolve) => {
      resolverRef.current = resolve;
      setConfirmation({
        title,
        message,
        confirmLabel,
        cancelLabel,
        danger,
      });
    });
  }, []);

  const closeConfirmation = useCallback((result) => {
    resolverRef.current?.(result);
    resolverRef.current = null;
    setConfirmation(null);
  }, []);

  useEffect(() => {
    const activeIds = new Set(notifications.map((item) => item.id));

    notifications.forEach((item) => {
      if (item.duration <= 0 || timersRef.current.has(item.id)) {
        return;
      }

      const timer = window.setTimeout(() => {
        timersRef.current.delete(item.id);
        dismiss(item.id);
      }, item.duration);

      timersRef.current.set(item.id, timer);
    });

    for (const [id, timer] of timersRef.current) {
      if (!activeIds.has(id)) {
        window.clearTimeout(timer);
        timersRef.current.delete(id);
      }
    }
  }, [notifications, dismiss]);

  useEffect(() => {
    const timers = timersRef.current;

    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }

      timers.clear();
      resolverRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (!confirmation) {
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;

      if (previousFocus?.isConnected) {
        previousFocus.focus();
      }

      return undefined;
    }

    cancelButtonRef.current?.focus();

    function handleKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeConfirmation(false);
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = dialogRef.current?.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );

      if (!focusable?.length) {
        event.preventDefault();
        dialogRef.current?.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        document.activeElement === last
      ) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirmation, closeConfirmation]);

  const value = { notify, confirmAction };

  return (
    <NotificationContext.Provider value={value}>
      {children}

      <div className="sh254-notification-stack" aria-live="polite" aria-relevant="additions">
        {notifications.map((item) => {
          const Icon = icons[item.type] || Info;

          return (
            <div
              className={`sh254-toast sh254-toast-${item.type}`}
              key={item.id}
              role={item.type === "error" ? "alert" : "status"}
            >
              <Icon className="sh254-toast-icon" size={21} aria-hidden="true" />
              <div className="sh254-toast-copy">
                <strong>{item.title}</strong>
                <p>{item.message}</p>
              </div>
              <button
                type="button"
                className="sh254-toast-close"
                onClick={() => dismiss(item.id)}
                aria-label="Dismiss notification"
              >
                <X size={17} />
              </button>
            </div>
          );
        })}
      </div>

      {confirmation && (
        <div
          className="sh254-dialog-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeConfirmation(false);
            }
          }}
        >
          <section
            ref={dialogRef}
            className="sh254-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sh254-dialog-title"
            aria-describedby="sh254-dialog-message"
            tabIndex={-1}
          >
            <div className={`sh254-dialog-symbol ${confirmation.danger ? "is-danger" : ""}`}>
              {confirmation.danger
                ? <AlertTriangle size={22} />
                : <Info size={22} />}
            </div>

            <h2 id="sh254-dialog-title">{confirmation.title}</h2>
            <p id="sh254-dialog-message">{confirmation.message}</p>

            <div className="sh254-dialog-actions">
              <button
                ref={cancelButtonRef}
                type="button"
                className="sh254-dialog-cancel"
                onClick={() => closeConfirmation(false)}
              >
                {confirmation.cancelLabel}
              </button>
              <button
                type="button"
                className={`sh254-dialog-confirm ${confirmation.danger ? "is-danger" : ""}`}
                onClick={() => closeConfirmation(true)}
              >
                {confirmation.confirmLabel}
              </button>
            </div>
          </section>
        </div>
      )}
    </NotificationContext.Provider>
  );
}
