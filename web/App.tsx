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
  Sparkles,
  X,
} from "lucide-react";
import { api, useConversation } from "./useConversation";
import styles from "./App.module.css";

type Recent = { capability: string; title: string; at: number };
const recentKey = "durable-chat:recents:v1";
const MessageMarkdown = lazy(() => import("./MessageMarkdown"));
const readCapability = () =>
  /^#\/chat\/([A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1] ?? null;
function loadRecents(): Recent[] {
  try {
    const value = JSON.parse(localStorage.getItem(recentKey) ?? "[]");
    return Array.isArray(value)
      ? value
          .filter(
            (x: Recent) =>
              typeof x.capability === "string" && typeof x.title === "string",
          )
          .slice(0, 12)
      : [];
  } catch {
    return [];
  }
}
const prompts = [
  {
    icon: Sparkles,
    label: "Follow your curiosity",
    text: "Explain something surprising about how the internet works. Use a simple analogy.",
  },
  {
    icon: MessageSquare,
    label: "Find the right words",
    text: "Help me write a warm, thoughtful thank-you note. Ask me who it is for first.",
  },
  {
    icon: RefreshCw,
    label: "Make a little plan",
    text: "Help me plan a weekend project I can actually finish. Ask me about my interests first.",
  },
];

function Brand({ small = false }: { small?: boolean }) {
  return (
    <span className={styles.brandMark} data-small={small}>
      <MessageSquare size={small ? 18 : 22} strokeWidth={1.8} />
      <span className={styles.brandDot} />
    </span>
  );
}

export function App() {
  const [capability, setCapability] = useState(readCapability);
  const [recents, setRecents] = useState(loadRecents);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<{
    runId: string;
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
    pending && !messages.some((m) => m.runId === pending.runId);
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
    info?.title ||
    "New conversation";
  const shareUrl = capability
    ? `${window.location.origin}/#/chat/${capability}`
    : "";

  useEffect(() => {
    const change = () => {
      setCapability(readCapability());
      setPending(null);
      setError(null);
      setText("");
      stickToBottom.current = true;
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    if (!capability) return;
    setRecents((previous) => {
      const next = [
        { capability, title, at: Date.now() },
        ...previous.filter((r) => r.capability !== capability),
      ].slice(0, 12);
      try {
        localStorage.setItem(recentKey, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, [capability, title]);
  useEffect(() => {
    document.title =
      title === "New conversation"
        ? "Durable Chat — Pick up where you left off"
        : `${title} — Durable Chat`;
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
    setCreating(true);
    setError(null);
    try {
      const result = await api<{ capability: string }>(
        "/api/chats",
        undefined,
        {},
      );
      window.location.hash = `/chat/${result.capability}`;
      setCapability(result.capability);
      return result.capability;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create a chat.");
      return null;
    } finally {
      setCreating(false);
    }
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = text.trim();
    if (!prompt || active || creating) return;
    setSending(true);
    setError(null);
    stickToBottom.current = true;
    let token = capability;
    try {
      if (!token) {
        token = await newChat();
        if (!token) return;
      }
      const attempt =
        submission.current?.token === token &&
        submission.current.text === prompt
          ? submission.current
          : { token, text: prompt, requestId: crypto.randomUUID() };
      submission.current = attempt;
      const result = await api<{ runId: string }>("/api/messages", token, {
        requestId: attempt.requestId,
        text: prompt,
      });
      submission.current = null;
      if (readCapability() === token) {
        setPending({ runId: result.runId, text: prompt });
        setText("");
      }
    } catch (e) {
      if (readCapability() === token) {
        setText(prompt);
        setError(
          e instanceof Error ? e.message : "Could not send your message.",
        );
      }
    } finally {
      setSending(false);
      textarea.current?.focus();
    }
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
        <a className={styles.brand} href="#" aria-label="Durable Chat home">
          <Brand />
          <span>
            durable<span className={styles.brandLight}>chat</span>
          </span>
        </a>
        <Button
          className={styles.newChat}
          onClick={() => void newChat()}
          disabled={creating}
        >
          <Plus size={17} />
          <span>New conversation</span>
          {creating ? (
            <LoaderCircle size={15} className={styles.spin} />
          ) : (
            <ArrowUpRight size={14} />
          )}
        </Button>
        <div className={styles.recentHeading}>
          YOUR CONVERSATIONS<span>THIS DEVICE</span>
        </div>
        <nav className={styles.recents} aria-label="Recent conversations">
          {recents.length === 0 ? (
            <p className={styles.noRecents}>
              A good place to start fresh.
              <br />
              Your chats will appear here.
            </p>
          ) : (
            recents.map((recent) => (
              <a
                key={recent.capability}
                href={`#/chat/${recent.capability}`}
                className={`${styles.recent} ${recent.capability === capability ? styles.selected : ""}`}
              >
                <MessageSquare size={15} />
                <span>{recent.title}</span>
                {recent.capability === capability && (
                  <span className={styles.selectedDot} />
                )}
              </a>
            ))
          )}
        </nav>
        <div className={styles.sidebarNote}>
          <span className={styles.noteIcon}>
            <Database size={18} />
          </span>
          <strong>A little more permanent.</strong>
          <p>
            Close the tab.
            <br />
            Keep the conversation.
          </p>
        </div>
        <a
          className={styles.sourceLink}
          href="https://github.com/samwillis/neon-durable-chat-demo"
          target="_blank"
          rel="noreferrer"
        >
          View the source
          <ArrowUpRight size={14} />
        </a>
        <div className={styles.powered}>
          Built with{" "}
          <a href="https://neon.com" target="_blank" rel="noreferrer">
            <span className={styles.neonLogo}>N</span>neon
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
            <span className={styles.demoTag}>DEMO</span>
          </div>
          <div className={styles.headerActions}>
            {capability && (
              <span className={styles.connection} data-status={connection}>
                <span />
                {connection === "live"
                  ? "Live"
                  : connection === "reconnecting"
                    ? "Reconnecting"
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
              aria-label="New conversation"
              onClick={() => void newChat()}
            >
              <Plus size={19} />
            </Button>
            <Button
              className={styles.shareButton}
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
              <div className={styles.welcomeBadge}>
                <span />A CONVERSATION WITH CONTINUITY
              </div>
              <h1>
                Good conversations
                <br />
                don’t disappear<span>.</span>
              </h1>
              <p className={styles.welcomeText}>
                Refresh the page. Switch devices.
                <br />
                Pick up right where you left off.
              </p>
              <div className={styles.features}>
                <span>
                  <Database size={14} />
                  Saved as you go
                </span>
                <span>
                  <RefreshCw size={14} />
                  Refresh-safe
                </span>
                <span>
                  <Link2 size={14} />
                  Yours to share
                </span>
              </div>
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
                    <Icon size={19} />
                    <span>{label}</span>
                    <ArrowUpRight size={15} />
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
              <div className={styles.threadStart}>
                <span />
                SAVED CONVERSATION
                <span />
              </div>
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
                      <Sparkles size={19} />
                    </div>
                  )}
                  <div className={styles.messageContent}>
                    {message.role === "assistant" && (
                      <div className={styles.messageLabel}>
                        Haiku<span>ON NEON</span>
                      </div>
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
                        <em>Thinking it through</em>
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
                <>
                  <article className={styles.userMessage}>
                    <div className={styles.messageContent}>
                      <p>{pending!.text}</p>
                    </div>
                  </article>
                  <div className={styles.pendingReply}>
                    <LoaderCircle size={15} className={styles.spin} />
                    Starting your reply…
                  </div>
                </>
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
            className={`${styles.composer} ${active ? styles.composerBusy : ""}`}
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
                active
                  ? "Your conversation is being saved as Haiku writes…"
                  : "What’s on your mind?"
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
                  <Sparkles size={12} />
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
                    !text.trim() || active || creating || Boolean(loadError)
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
            <span>
              <span className={styles.savedDot} />
              Every message has a place to come back to.
            </span>
            <Button onClick={() => setInfoOpen(true)}>
              How it works
              <ArrowUpRight size={11} />
            </Button>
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
              Keep the conversation going.
            </Dialog.Title>
            <Dialog.Description className={styles.dialogDescription}>
              Open this link on another device, or share it with someone. You’ll
              see the same conversation, live.
            </Dialog.Description>
            <label className={styles.linkLabel} htmlFor="share-url">
              YOUR CHAT LINK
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
              Anyone with this link can read the chat and send messages. Share
              it thoughtfully. Chats are kept for 30 days.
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
              A chat with a memory
              <br />
              for the conversation.
            </Dialog.Title>
            <Dialog.Description className={styles.dialogDescription}>
              Ordinary streaming ends with the connection. Durable Chat saves
              output before delivering it, so you can reconnect to the same
              conversation.
            </Dialog.Description>
            <ul className={styles.aboutList}>
              <li>
                <RefreshCw size={18} />
                <div>
                  <strong>Go ahead. Refresh.</strong>
                  <p>Your reply keeps going while you reconnect.</p>
                </div>
              </li>
              <li>
                <Link2 size={18} />
                <div>
                  <strong>One link. Any device.</strong>
                  <p>Every reader follows the same durable history.</p>
                </div>
              </li>
              <li>
                <Database size={18} />
                <div>
                  <strong>Built entirely on Neon.</strong>
                  <p>
                    Functions, Postgres, Realtime, Object Storage, and Haiku
                    through AI Gateway.
                  </p>
                </div>
              </li>
            </ul>
            <p className={styles.shareNotice}>
              This is a public demo with usage limits. Anyone with a chat link
              can participate. Output survives connection loss; an interrupted
              model process is marked so you can continue explicitly.
            </p>
            <a
              className={styles.primaryButton}
              href="https://github.com/samwillis/neon-durable-chat-demo"
              target="_blank"
              rel="noreferrer"
            >
              Explore the source
              <ArrowUpRight size={16} />
            </a>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
