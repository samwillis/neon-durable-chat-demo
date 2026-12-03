import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@base-ui/react/button";
import { Dialog } from "@base-ui/react/dialog";
import { Link, useMatch, useNavigate, useRouter } from "@tanstack/react-router";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  Database,
  Info,
  Link2,
  LoaderCircle,
  MessageSquare,
  Plus,
  RefreshCw,
  Code2,
  FileText,
  ListTodo,
  X,
} from "lucide-react";
import { api, useConversation } from "./useConversation";
import styles from "./App.module.css";

type Recent = { capability: string; title: string; createdAt: number | null };
const recentKey = "durable-chat:recents:v1";
const MessageMarkdown = lazy(() => import("./MessageMarkdown"));
function loadRecents(): Recent[] {
  try {
    const value = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(value)
      ? value
          .filter(
            (item) =>
              typeof item?.capability === "string" &&
              typeof item.title === "string",
          )
          .slice(0, 12)
          .map((item) => ({
            capability: item.capability,
            title: item.title,
            createdAt:
              typeof item.createdAt === "number" &&
              Number.isFinite(item.createdAt)
                ? item.createdAt
                : null,
          }))
      : [];
  } catch {
    return [];
  }
}
function saveRecents(recents: Recent[]): Recent[] {
  try {
    localStorage.setItem(recentKey, JSON.stringify(recents));
  } catch {}
  return recents;
}
function byCreation(a: Recent, b: Recent) {
  return (
    (b.createdAt ?? 0) - (a.createdAt ?? 0) ||
    a.capability.localeCompare(b.capability)
  );
}
const prompts = [
  {
    icon: Code2,
    label: "Explain some code",
    text: "Help me understand a piece of code. I'll paste it next.",
  },
  {
    icon: FileText,
    label: "Review a draft",
    text: "Review a draft for clarity and suggest edits. I'll paste it next.",
  },
  {
    icon: ListTodo,
    label: "Plan a project",
    text: "Help me break a project into practical steps. Ask what I'm working on.",
  },
];

function Brand({ small = false }: { small?: boolean }) {
  return (
    <span className={styles.brandMark} data-small={small}>
      <MessageSquare size={small ? 18 : 22} strokeWidth={1.8} />
    </span>
  );
}

export function App() {
  const router = useRouter();
  const navigate = useNavigate();
  const capability =
    useMatch({
      from: "/_app/chat/$capability",
      shouldThrow: false,
      select: (match) => match.params.capability,
    }) ?? null;
  const readCapability = () => {
    for (const match of router.state.matches) {
      if (match.routeId === "/_app/chat/$capability")
        return match.params.capability;
    }
    return null;
  };
  const [recents, setRecents] = useState(loadRecents);
  const [recentDatesReady, setRecentDatesReady] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [deferred, setDeferred] = useState<{
    capability: string;
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false),
    [infoOpen, setInfoOpen] = useState(false),
    [copied, setCopied] = useState(false);
  const [creating, setCreating] = useState(false);
  const {
    conversation,
    info,
    connection,
    error: loadError,
    ready,
    send: sendToChat,
  } = useConversation(capability);
  const scroller = useRef<HTMLDivElement>(null),
    textarea = useRef<HTMLTextAreaElement>(null),
    stickToBottom = useRef(true);
  const submission = useRef<{
    token: string;
    text: string;
    requestId: string;
  } | null>(null);
  const messages = conversation.messages;
  const pendingVisible =
    messages.at(-1)?.role === "user" &&
    Boolean(conversation.activeRunId || info?.activeRun);
  const remotePending =
    info?.activeRun &&
    !messages.some(
      (m) =>
        m.runId === info.activeRun!.id &&
        m.role === "assistant" &&
        m.status !== "streaming",
    );
  const active = Boolean(
    conversation.activeRunId || pendingVisible || sending || remotePending,
  );
  const title =
    messages
      .find((m) => m.role === "user")
      ?.text.replace(/\s+/g, " ")
      .slice(0, 52) ||
    (info?.title === "New conversation" ? "New chat" : info?.title) ||
    "New chat";
  const shareUrl = capability
    ? new URL(
        router.history.createHref(
          router.buildLocation({
            to: "/chat/$capability",
            params: { capability },
          }).href,
        ),
        window.location.href,
      ).href
    : "";

  useEffect(() => {
    setSending(false);
    setError(null);
    setText("");
    setShareOpen(false);
    setInfoOpen(false);
    stickToBottom.current = true;
  }, [capability]);
  useEffect(() => {
    const abort = new AbortController();
    const unknown = loadRecents().filter((recent) => recent.createdAt === null);
    void Promise.allSettled(
      unknown.map(async (recent) => {
        const metadata = await api<{ createdAt: string }>(
          "/api/chat/info",
          recent.capability,
          undefined,
          AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        );
        const createdAt = Date.parse(metadata.createdAt);
        if (!Number.isFinite(createdAt))
          throw new Error("Invalid chat creation date");
        return { capability: recent.capability, createdAt };
      }),
    ).then((results) => {
      if (abort.signal.aborted) return;
      const dates = new Map(
        results.flatMap((result) =>
          result.status === "fulfilled"
            ? [[result.value.capability, result.value.createdAt] as const]
            : [],
        ),
      );
      setRecents((previous) =>
        saveRecents(
          previous
            .map((recent) => ({
              ...recent,
              createdAt: dates.get(recent.capability) ?? recent.createdAt,
            }))
            .sort(byCreation),
        ),
      );
      setRecentDatesReady(true);
    });
    return () => abort.abort();
  }, []);
  useEffect(() => {
    if (!capability || !info?.createdAt) return;
    const createdAt = Date.parse(info.createdAt);
    if (!Number.isFinite(createdAt)) return;
    setRecents((previous) => {
      const existing = previous.find(
        (recent) => recent.capability === capability,
      );
      const next = existing
        ? previous.map((recent) =>
            recent.capability === capability
              ? { capability, title, createdAt }
              : recent,
          )
        : [...previous, { capability, title, createdAt }];
      return saveRecents(
        (recentDatesReady ? next.sort(byCreation) : next).slice(0, 12),
      );
    });
  }, [capability, title, info?.createdAt, recentDatesReady]);
  useEffect(() => {
    document.title =
      title === "New chat" ? "Durable Chat" : `${title} — Durable Chat`;
  }, [title]);
  useEffect(() => {
    if ((messages.length > 0 || pendingVisible) && stickToBottom.current)
      scroller.current?.scrollTo({
        top: scroller.current.scrollHeight,
        behavior: "instant",
      });
  }, [messages, pendingVisible]);
  useEffect(() => {
    if (textarea.current) {
      textarea.current.style.height = "auto";
      textarea.current.style.height = `${Math.min(textarea.current.scrollHeight, 180)}px`;
    }
  }, [text]);
  const newChat = async () => {
    const origin = router.state.location.href;
    setCreating(true);
    setError(null);
    try {
      const result = await api<{ capability: string }>(
        "/api/chats",
        undefined,
        {},
      );
      if (router.state.location.href !== origin) return null;
      await navigate({
        to: "/chat/$capability",
        params: { capability: result.capability },
      });
      return result.capability;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create a chat.");
      return null;
    } finally {
      setCreating(false);
    }
  };
  const performSend = async (prompt: string, token: string) => {
    setSending(true);
    setError(null);
    stickToBottom.current = true;
    const attempt =
      submission.current?.token === token && submission.current.text === prompt
        ? submission.current
        : { token, text: prompt, requestId: crypto.randomUUID() };
    submission.current = attempt;
    try {
      await sendToChat(prompt, attempt.requestId);
      if (submission.current === attempt) submission.current = null;
    } catch (failure) {
      if (readCapability() === token) {
        setText(prompt);
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not send your message.",
        );
      }
    } finally {
      if (readCapability() === token) {
        setSending(false);
        textarea.current?.focus();
      }
    }
  };
  useEffect(() => {
    if (!deferred || deferred.capability !== capability || !ready) return;
    const outgoing = deferred;
    setDeferred(null);
    setText("");
    void performSend(outgoing.text, outgoing.capability);
  }, [deferred, capability, ready]);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = text.trim();
    if (!prompt || active || creating || (capability && !ready)) return;
    if (!capability) {
      const token = await newChat();
      if (token) setDeferred({ capability: token, text: prompt });
      return;
    }
    setText("");
    await performSend(prompt, capability);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copy the link from the box below.");
    }
  };
  const hasMessages = messages.length > 0 || Boolean(pendingVisible);

  return (
    <div className={styles.app}>
      <aside className={styles.sidebar}>
        <Link className={styles.brand} to="/" aria-label="Durable Chat home">
          <Brand />
          <span>Durable Chat</span>
        </Link>
        <Button
          className={styles.newChat}
          onClick={() => void newChat()}
          disabled={creating}
        >
          <Plus size={17} />
          <span>New chat</span>
          {creating && <LoaderCircle size={15} className={styles.spin} />}
        </Button>
        <div className={styles.recentHeading}>
          Recent chats<span>This device</span>
        </div>
        <nav className={styles.recents} aria-label="Recent conversations">
          {recents.length === 0 ? (
            <p className={styles.noRecents}>No recent chats.</p>
          ) : (
            recents.map((recent) => (
              <Link
                key={recent.capability}
                to="/chat/$capability"
                params={{ capability: recent.capability }}
                className={`${styles.recent} ${recent.capability === capability ? styles.selected : ""}`}
              >
                <MessageSquare size={15} />
                <span>{recent.title}</span>
                {recent.capability === capability && (
                  <span className={styles.selectedDot} />
                )}
              </Link>
            ))
          )}
        </nav>
        <a
          className={styles.sourceLink}
          href="https://github.com/samwillis/neon-durable-chat-demo"
          target="_blank"
          rel="noreferrer"
        >
          Source code
          <ArrowUpRight size={14} />
        </a>
        <div className={styles.powered}>
          Built on{" "}
          <a href="https://neon.com" target="_blank" rel="noreferrer">
            <img src="/neon-logo.svg" alt="Neon" width="70" height="20" />
          </a>
        </div>
      </aside>

      <main className={styles.main}>
        <header className={styles.header}>
          <div className={styles.breadcrumb}>
            <span className={styles.mobileBrand}>
              <Brand small />
            </span>
            <MessageSquare size={16} className={styles.breadcrumbIcon} />
            <span>{title}</span>
          </div>
          <div className={styles.headerActions}>
            {capability && (
              <span className={styles.connection} data-status={connection}>
                <span />
                {connection === "live"
                  ? "Live"
                  : connection === "reconnecting"
                    ? "Reconnecting"
                    : connection === "idle"
                      ? "Unavailable"
                      : "Connecting"}
              </span>
            )}
            <Button
              className={styles.iconButton}
              aria-label="About Durable Chat"
              onClick={() => setInfoOpen(true)}
            >
              <Info size={18} />
            </Button>
            <Button
              className={`${styles.iconButton} ${styles.mobileNew}`}
              aria-label="New chat"
              onClick={() => void newChat()}
              disabled={creating}
            >
              <Plus size={19} />
            </Button>
            <Button
              className={styles.shareButton}
              aria-label="Share chat"
              disabled={!capability}
              onClick={() => {
                setCopied(false);
                setShareOpen(true);
              }}
            >
              <Link2 size={16} />
              <span>Share chat</span>
            </Button>
          </div>
        </header>

        <div
          className={styles.scrollArea}
          ref={scroller}
          onScroll={() => {
            const el = scroller.current;
            if (el)
              stickToBottom.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 140;
          }}
        >
          {!hasMessages ? (
            <section className={styles.welcome}>
              <h1>Start a chat</h1>
              <p className={styles.welcomeText}>
                Built with <strong>Durable Streams</strong> on{" "}
                <strong>Neon</strong>. Replies are saved as they’re generated,
                so you can refresh or continue on another device.
              </p>
              <Button
                className={styles.learnMore}
                onClick={() => setInfoOpen(true)}
              >
                Learn more
              </Button>
              <div className={styles.suggestions}>
                {prompts.map(({ icon: Icon, label, text: prompt }) => (
                  <Button
                    className={styles.suggestion}
                    key={label}
                    onClick={() => {
                      setText(prompt);
                      textarea.current?.focus();
                    }}
                  >
                    <Icon size={17} />
                    <span>{label}</span>
                  </Button>
                ))}
              </div>
            </section>
          ) : (
            <section
              className={styles.thread}
              aria-label="Conversation"
              aria-busy={active}
            >
              {messages.map((message) => (
                <article
                  key={message.id}
                  className={
                    message.role === "user"
                      ? styles.userMessage
                      : styles.assistantMessage
                  }
                  data-message-role={message.role}
                  data-status={message.status}
                >
                  {message.role === "assistant" && (
                    <div className={styles.assistantAvatar}>
                      <MessageSquare size={17} />
                    </div>
                  )}
                  <div className={styles.messageContent}>
                    {message.role === "assistant" && (
                      <div className={styles.messageLabel}>Haiku</div>
                    )}
                    {message.text ? (
                      <div className={styles.prose}>
                        <Suspense fallback={<p>{message.text}</p>}>
                          <MessageMarkdown text={message.text} />
                        </Suspense>
                      </div>
                    ) : message.status === "streaming" ? (
                      <div className={styles.thinking}>
                        <span />
                        <span />
                        <span />
                        <em>Thinking…</em>
                      </div>
                    ) : null}
                    {message.status === "streaming" && message.text && (
                      <span className={styles.cursor} />
                    )}
                    {["error", "interrupted"].includes(message.status) && (
                      <p className={styles.interrupted}>
                        This reply was interrupted. The output above is saved;
                        send another message to continue.
                      </p>
                    )}
                    {message.role === "assistant" &&
                      message.status === "complete" && (
                        <div className={styles.messageFoot}>
                          <Check size={12} />
                          Saved
                          {message.durationMs
                            ? ` · ${(message.durationMs / 1000).toFixed(1)}s`
                            : ""}
                        </div>
                      )}
                  </div>
                </article>
              ))}
              {pendingVisible && (
                <div className={styles.pendingReply}>
                  <LoaderCircle size={15} className={styles.spin} />
                  Starting…
                </div>
              )}
            </section>
          )}
        </div>

        <div className={styles.composerArea}>
          {(error || loadError) && (
            <div role="alert" className={styles.error}>
              {error || loadError}
              {error && (
                <Button
                  aria-label="Dismiss error"
                  className={styles.dismissError}
                  onClick={() => setError(null)}
                >
                  <X size={14} />
                </Button>
              )}
            </div>
          )}
          <form
            className={styles.composer}
            onSubmit={(event) => void send(event)}
          >
            <label className={styles.srOnly} htmlFor="message">
              Your message
            </label>
            <textarea
              id="message"
              ref={textarea}
              value={text}
              maxLength={6000}
              rows={2}
              placeholder={
                active ? "Write your next message…" : "Message Haiku…"
              }
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  void send();
                }
              }}
            />
            <div className={styles.composerBottom}>
              <span className={styles.model}>
                <span className={styles.modelIcon}>
                  <MessageSquare size={14} />
                </span>
                Claude Haiku 5.5
              </span>
              <div className={styles.sendGroup}>
                <span className={styles.keyboardHint}>
                  {active ? (
                    <>
                      <span className={styles.generatingDot} />
                      Generating
                    </>
                  ) : (
                    <>↵ to send</>
                  )}
                </span>
                <Button
                  className={styles.sendButton}
                  type="submit"
                  disabled={
                    !text.trim() ||
                    active ||
                    creating ||
                    Boolean(loadError) ||
                    Boolean(capability && !ready)
                  }
                  aria-label="Send message"
                >
                  {sending || creating ? (
                    <LoaderCircle size={19} className={styles.spin} />
                  ) : (
                    <ArrowUp size={20} />
                  )}
                </Button>
              </div>
            </div>
          </form>
          <div className={styles.composerFoot}>
            <span>Chats are saved for 30 days.</span>
            <Button onClick={() => setInfoOpen(true)}>About</Button>
          </div>
        </div>
      </main>

      <Dialog.Root open={shareOpen} onOpenChange={setShareOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className={styles.backdrop} />
          <Dialog.Popup className={styles.dialog}>
            <Dialog.Close
              className={styles.closeDialog}
              aria-label="Close sharing dialog"
            >
              <X size={19} />
            </Dialog.Close>
            <div className={styles.dialogIcon}>
              <Link2 size={25} />
            </div>
            <Dialog.Title className={styles.dialogTitle}>
              Share chat
            </Dialog.Title>
            <Dialog.Description className={styles.dialogDescription}>
              Open this link on another device or share it with someone.
            </Dialog.Description>
            <label className={styles.linkLabel} htmlFor="share-url">
              Chat link
            </label>
            <div className={styles.copyField}>
              <input
                id="share-url"
                readOnly
                value={shareUrl}
                onFocus={(e) => e.target.select()}
              />
              <Button onClick={() => void copy()} aria-label="Copy chat link">
                {copied ? <Check size={17} /> : <Copy size={17} />}
              </Button>
            </div>
            <p className={styles.shareNotice}>
              Anyone with this link can read and send messages. Chats expire
              after 30 days.
            </p>
            <Button
              className={styles.primaryButton}
              onClick={() => void copy()}
            >
              {copied ? (
                <>
                  <Check size={16} />
                  Copied
                </>
              ) : (
                <>
                  <Copy size={16} />
                  Copy link
                </>
              )}
            </Button>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={infoOpen} onOpenChange={setInfoOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className={styles.backdrop} />
          <Dialog.Popup className={styles.dialog}>
            <Dialog.Close
              className={styles.closeDialog}
              aria-label="Close about dialog"
            >
              <X size={19} />
            </Dialog.Close>
            <div className={styles.dialogIcon}>
              <Database size={25} />
            </div>
            <Dialog.Title className={styles.dialogTitle}>
              About Durable Chat
            </Dialog.Title>
            <Dialog.Description className={styles.dialogDescription}>
              A chat demo built with Durable Streams and Neon.
            </Dialog.Description>
            <ul className={styles.aboutList}>
              <li>
                <RefreshCw size={18} />
                <div>
                  <strong>Saved replies</strong>
                  <p>Refresh or reconnect to read saved output.</p>
                </div>
              </li>
              <li>
                <Link2 size={18} />
                <div>
                  <strong>Shared chats</strong>
                  <p>The same link opens the same chat on any device.</p>
                </div>
              </li>
              <li>
                <Database size={18} />
                <div>
                  <strong>Neon backend</strong>
                  <p>
                    Functions, Postgres, Realtime, Object Storage, and Haiku
                    through AI Gateway.
                  </p>
                </div>
              </li>
            </ul>
            <p className={styles.shareNotice}>
              This public demo has usage limits. If a model run fails, its saved
              output remains available.
            </p>
            <a
              className={styles.documentationLink}
              href="https://durablestreams.com/"
              target="_blank"
              rel="noreferrer"
            >
              Durable Streams documentation <ArrowUpRight size={14} />
            </a>
            <a
              className={styles.primaryButton}
              href="https://github.com/samwillis/neon-durable-chat-demo"
              target="_blank"
              rel="noreferrer"
            >
              View source
              <ArrowUpRight size={16} />
            </a>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
