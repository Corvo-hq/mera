import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Pause, Play, Square, Radio, MonitorSpeaker, Mic, Target, Bot, Languages, Fingerprint, ExternalLink, ArrowDownToLine, ChevronRight } from "lucide-react";
import type {
  AgentDTO,
  CardDTO,
  ClientMessage,
  LivePhase,
  MeetingDTO,
  NormalizedSegment,
  SegmentDTO,
  ServerMessage,
  SpeakerAssignment,
} from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useMe } from "../lib/auth";
import { useToast } from "../lib/toast";
import { emit } from "../lib/data";
import { PreflightPill, usePreflight } from "../components/Preflight";
import { CaptureHelp, captureProblem, type CaptureProblem } from "../components/CaptureHelp";
import { startCapture, getSpeechRecognition, type CaptureHandle, type SpeechRecognitionLike, type CaptureMode } from "../audio/capture";
import { Badge, Button, ErrorBox, LevelMeter, Modal, PageLoader } from "../components/ui";
import { Transcript, jumpToSegment, resolveSpeaker } from "../components/Transcript";
import { CardIcon } from "../components/CardIcon";
import { SpeakerDialog, type RelabelValue } from "../components/SpeakerDialog";
import { cx, fmtDuration } from "../lib/format";
import { LivePipPanel, PipIcon, useLivePip } from "../components/LivePip";

function upsert(list: SegmentDTO[], seg: SegmentDTO): SegmentDTO[] {
  const i = list.findIndex((s) => s.id === seg.id);
  if (i >= 0) {
    const copy = list.slice();
    copy[i] = { ...seg, translation: seg.translation ?? list[i].translation };
    return copy;
  }
  const out = [...list, seg];
  out.sort((a, b) => a.seq - b.seq || a.startMs - b.startMs);
  return out;
}

export function LiveMeetingPage() {
  const { id } = useParams();
  const { t } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const toast = useToast();

  const [meeting, setMeeting] = useState<MeetingDTO | null>(null);
  const [agent, setAgent] = useState<AgentDTO | null>(null);
  const [segments, setSegments] = useState<SegmentDTO[]>([]);
  const [speakers, setSpeakers] = useState<SpeakerAssignment[]>([]);
  const [cards, setCards] = useState<CardDTO[]>([]);
  const [phase, setPhase] = useState<LivePhase | "idle">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<CaptureProblem | null>(null);
  const pf = usePreflight(meeting ? meeting.captureSource !== "mic" : true, meeting?.translateTo ?? null);
  const [pfOpen, setPfOpen] = useState(false);
  const [pfPrompt, setPfPrompt] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [hasTab, setHasTab] = useState(false);
  const [info, setInfo] = useState<{ asr: string; voiceprint: string; liveVoiceMatching: boolean } | null>(null);
  const [relabel, setRelabel] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const pip = useLivePip();

  const wsRef = useRef<WebSocket | null>(null);
  const capRef = useRef<CaptureHandle | null>(null);
  const srRef = useRef<SpeechRecognitionLike | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const t0Ref = useRef(0);
  const endedRef = useRef(false);

  const browserAsr = me.capabilities.asr === "webspeech";

  useEffect(() => {
    if (!id) return;
    Promise.all([
      api.get<MeetingDTO>(`/api/meetings/${id}`),
      api.get<{ segments: SegmentDTO[]; speakers: SpeakerAssignment[]; cards: CardDTO[] }>(`/api/meetings/${id}/transcript`),
      api.get<AgentDTO[]>("/api/agents"),
    ])
      .then(([m, tr, agents]) => {
        if (m.status === "ended") {
          nav(`/meetings/${id}`, { replace: true });
          return;
        }
        setMeeting(m);
        setSegments(tr.segments);
        setSpeakers(tr.speakers);
        setCards([...tr.cards].reverse());
        setAgent(agents.find((a) => a.id === m.agentId) ?? null);
      })
      .catch((e) => setError(errMsg(e)));
  }, [id, nav]);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const teardown = useCallback(() => {
    capRef.current?.stop();
    capRef.current = null;
    const sr = srRef.current;
    srRef.current = null;
    try {
      sr?.abort();
    } catch {
      /* ignore */
    }
    wsRef.current?.close();
    wsRef.current = null;
  }, []);

  useEffect(() => teardown, [teardown]);

  // keep the newest line in view unless the user scrolled up
  useEffect(() => {
    const el = scrollRef.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [segments, follow]);

  const onMessage = useCallback(
    (msg: ServerMessage) => {
      switch (msg.type) {
        case "ready":
          setInfo({ asr: msg.asr, voiceprint: msg.voiceprint, liveVoiceMatching: msg.liveVoiceMatching });
          t0Ref.current = performance.now() - msg.resumedFromMs;
          break;
        case "phase":
          setPhase(msg.phase);
          break;
        case "segment":
          setSegments((l) => upsert(l, msg.segment));
          break;
        case "translation":
          setSegments((l) => l.map((s) => (s.id === msg.segmentId ? { ...s, translation: msg.translation } : s)));
          break;
        case "speakers":
          setSpeakers(msg.speakers);
          break;
        case "card":
          setCards((c) => [msg.card, ...c.filter((x) => x.id !== msg.card.id)]);
          break;
        case "elapsed":
          setElapsed(msg.ms);
          break;
        case "error":
          if (msg.fatal) setError(msg.message);
          else toast(msg.message, "error");
          break;
        case "ended":
          endedRef.current = true;
          teardown();
          emit("meetings");
          nav(`/meetings/${msg.meetingId}`);
          break;
        case "pong":
          break;
      }
    },
    [nav, teardown, toast],
  );

  // tick the local timer between server "elapsed" messages
  useEffect(() => {
    if (phase !== "live" && phase !== "calibrating") return;
    const iv = setInterval(() => setElapsed((e) => e + 1000), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  function startBrowserAsr() {
    const SR = getSpeechRecognition();
    if (!SR) {
      setError(t("live.noWebSpeech"));
      return;
    }
    let n = 0;
    let curId = `wsr-${Date.now()}-${n}`;
    let segStart = 0;
    const rec = new SR();
    rec.lang = meeting?.language === "en" ? "en-US" : meeting?.language === "zh-TW" ? "zh-TW" : me.user.locale === "en" ? "en-US" : "zh-TW";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        const now = performance.now() - t0Ref.current;
        if (!segStart) segStart = now;
        const segment: NormalizedSegment = {
          segmentId: curId,
          text: r[0].transcript.trim(),
          isFinal: r.isFinal,
          speakerLabel: null,
          startMs: Math.max(0, Math.round(segStart)),
          endMs: Math.round(now),
          lang: rec.lang.startsWith("en") ? "en" : "zh",
        };
        send({ type: "text", segment });
        if (r.isFinal) {
          n++;
          curId = `wsr-${Date.now()}-${n}`;
          segStart = 0;
        }
      }
    };
    rec.onerror = () => {};
    rec.onend = () => {
      if (srRef.current === rec) {
        try {
          rec.start();
        } catch {
          /* ignore */
        }
      }
    };
    srRef.current = rec;
    rec.start();
  }

  function openCapture(mode: CaptureMode) {
    return startCapture({
      mode,
      onFrame: (pcm) => {
        if (browserAsr) return;
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) ws.send(pcm);
      },
      onLevel: setLevel,
      onTabEnded: () => {
        setHasTab(false);
        toast(t("live.tabEnded"), "error");
      },
    });
  }

  /** Add the meeting tab's audio mid-meeting (e.g. a mic-only start that moved to a call). */
  async function shareTab() {
    try {
      const next = await openCapture("tab+mic");
      const prev = capRef.current;
      capRef.current = next;
      prev?.stop();
      setHasTab(next.hasTab);
      if (phase === "paused") next.setPaused(true);
    } catch (e) {
      const p = captureProblem(errMsg(e));
      toast(p ? t(`capture.${p}`) : errMsg(e), "error");
    }
  }

  async function begin(override?: CaptureMode, force = false) {
    if (!meeting) return;
    if (!force && !override && pf.status === "error") {
      setPfPrompt(true);
      setPfOpen(true);
      return;
    }
    setPfOpen(false);
    setPfPrompt(false);
    setStarting(true);
    setError(null);
    setProblem(null);
    try {
      const mode: CaptureMode = override ?? (meeting.captureSource === "mic" ? "mic" : "tab+mic");
      const cap = await openCapture(mode);
      capRef.current = cap;
      setHasTab(cap.hasTab);

      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/ws/meetings/${meeting.id}`);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;
      setPhase("connecting");
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: "start", sampleRate: 16000 } satisfies ClientMessage));
        t0Ref.current = performance.now();
        if (browserAsr) startBrowserAsr();
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== "string") return;
        try {
          onMessage(JSON.parse(ev.data) as ServerMessage);
        } catch {
          /* ignore malformed */
        }
      };
      ws.onclose = () => {
        if (!endedRef.current && wsRef.current === ws) {
          setPhase("idle");
          setError(t("live.disconnected"));
          capRef.current?.stop();
          capRef.current = null;
        }
      };
    } catch (e) {
      const m = errMsg(e);
      const p = captureProblem(m);
      if (p) setProblem(p);
      else setError(t("live.captureError", { error: m }));
      teardown();
      setPhase("idle");
    } finally {
      setStarting(false);
    }
  }

  function pause() {
    send({ type: "pause" });
    capRef.current?.setPaused(true);
    setPhase("paused");
  }
  function resume() {
    send({ type: "resume" });
    capRef.current?.setPaused(false);
  }
  async function stop() {
    setStopping(true);
    send({ type: "stop" });
    capRef.current?.stop();
    capRef.current = null;
    // fall back to the report page if the server doesn't confirm in time
    setTimeout(() => {
      if (!endedRef.current) {
        endedRef.current = true;
        teardown();
        emit("meetings");
        nav(`/meetings/${id}`);
      }
    }, 6000);
  }

  async function saveRelabel(v: RelabelValue) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      send({ type: "relabel", ...v });
    } else {
      const s = await api.post<SpeakerAssignment[]>(`/api/meetings/${id}/speakers`, v);
      setSpeakers(s);
    }
  }

  if (error && !meeting) return <div className="p-6"><ErrorBox message={error} /></div>;
  if (!meeting) return <PageLoader />;

  const running = phase === "live" || phase === "calibrating" || phase === "paused" || phase === "connecting";
  const relabelSeg = relabel ? segments.find((s) => s.speakerLabel === relabel) : undefined;
  const relabelInfo = relabelSeg ? resolveSpeaker(relabelSeg, speakers) : null;

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-paper-3 px-5 py-3.5 dark:border-ink-3">
        <div className="min-w-0 flex-1">
          <nav aria-label="breadcrumb" className="muted flex items-center gap-1 text-xs">
            {meeting.projectId ? <Link to={`/projects/${meeting.projectId}`} className="hover:underline">{meeting.projectName}</Link> : <Link to="/meetings" className="hover:underline">{t("nav.meetings")}</Link>}
            <ChevronRight className="size-3" />
            <span>{t("live.crumb")}</span>
          </nav>
          <h1 className="mt-0.5 truncate text-lg font-semibold tracking-tight">{meeting.title || t("meeting.untitled")}</h1>
          {meeting.objective && meeting.objective.trim() !== (meeting.title ?? "").trim() && (
            <p className="muted mt-0.5 flex max-w-2xl items-center gap-1.5 text-sm">
              <Target className="size-3.5 shrink-0 opacity-70" />
              <span className="truncate">{meeting.objective}</span>
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {agent && (
              <MetaPill icon={<Bot className="size-3.5" />} label={t("live.metaAgent")}>
                {agent.builtin ? t(`agents.builtin.${agent.key}.name`, { defaultValue: agent.name }) : agent.name}
              </MetaPill>
            )}
            {meeting.translateTo && (
              <MetaPill icon={<Languages className="size-3.5" />} label={t("live.metaTranslate")}>
                {meeting.translateTo === "en" ? "English" : "繁體中文"}
              </MetaPill>
            )}
            {meeting.meetUrl && (
              <a href={meeting.meetUrl} target="_blank" rel="noreferrer" className="inline-flex h-6 items-center gap-1 rounded-md border border-paper-3 px-2 text-xs hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3">
                <ExternalLink className="size-3.5 opacity-60" /> Google Meet
              </a>
            )}
          </div>
        </div>
        {!running && <PreflightPill pf={pf} open={pfOpen} setOpen={(v) => (setPfOpen(v), v || setPfPrompt(false))} onStartAnyway={pfPrompt ? () => void begin(undefined, true) : undefined} />}
        <PhaseBadge phase={phase} />
        <span className="font-mono text-sm tabular-nums">{fmtDuration(elapsed)}</span>
        {running && <LevelMeter level={level} />}
        {pip.isOpen ? (
          <Button variant="ghost" onClick={pip.close} title={t("pip.close")} aria-label={t("pip.close")}>
            <PipIcon className="size-4" />
          </Button>
        ) : (
          <Button
            variant="ghost"
            disabled={!pip.supported}
            title={pip.supported ? t("pip.hint") : t("pip.unsupported")}
            onClick={() => void pip.open().catch((e) => toast(errMsg(e), "error"))}
          >
            <PipIcon className="size-4" /> {t("pip.open")}
          </Button>
        )}
        {!running ? (
          <Button variant="accent" onClick={() => void begin()} loading={starting}>
            <Radio className="size-4" /> {segments.length ? t("live.resume") : t("live.start")}
          </Button>
        ) : (
          <>
            {phase === "paused" ? (
              <Button variant="secondary" onClick={resume}>
                <Play className="size-4" /> {t("live.resumeBtn")}
              </Button>
            ) : (
              <Button variant="secondary" onClick={pause} disabled={phase === "connecting"}>
                <Pause className="size-4" /> {t("live.pause")}
              </Button>
            )}
            {!hasTab && !browserAsr && (
              <Button variant="secondary" onClick={shareTab} title={t("live.shareTabHint")}>
                <MonitorSpeaker className="size-4" /> {t("live.shareTab")}
              </Button>
            )}
            <Button variant="danger" onClick={() => setConfirmEnd(true)} loading={stopping}>
              <Square className="size-4" /> {t("live.stop")}
            </Button>
          </>
        )}
      </header>
      <Modal open={confirmEnd} onClose={() => setConfirmEnd(false)} title={t("live.endTitle")}>
        <p className="mb-5 text-sm">{segments.length ? t("live.endBody") : t("live.endEmpty")}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirmEnd(false)}>
            {t("live.keepGoing")}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              setConfirmEnd(false);
              void stop();
            }}
          >
            <Square className="size-4" /> {t("live.stop")}
          </Button>
        </div>
      </Modal>

      {error && (
        <div className="px-5 pt-3">
          <ErrorBox message={error} />
        </div>
      )}
      {problem && phase === "idle" && (
        <div className="px-5 pt-3">
          <CaptureHelp problem={problem} busy={starting} onRetryTab={() => void begin()} onUseMic={() => void begin("mic")} />
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1fr_360px]">
        <div className="relative min-h-0">
          <div
            ref={scrollRef}
            className="h-full overflow-y-auto px-5 py-4"
            onScroll={(e) => {
              const el = e.currentTarget;
              setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
            }}
          >
            {phase === "idle" && segments.length === 0 ? (
              <PreStart meeting={meeting} browserAsr={browserAsr} />
            ) : segments.length === 0 ? (
              <div className="muted py-16 text-center text-sm">{phase === "calibrating" ? t("live.calibratingHint") : t("live.listening")}</div>
            ) : (
              <Transcript segments={segments} speakers={speakers} onSpeakerClick={setRelabel} />
            )}
          </div>
          {!follow && (
            <button onClick={() => setFollow(true)} className="surface absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 px-3 py-1 text-xs shadow">
              <ArrowDownToLine className="size-3" /> {t("live.latest")}
            </button>
          )}
        </div>

        <aside className="min-h-0 overflow-y-auto border-t border-paper-3 bg-paper-2/50 p-4 lg:border-l lg:border-t-0 dark:border-ink-3 dark:bg-ink-2/40">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t("live.guidance")}</h2>
            {info && (
              <span className="muted flex items-center gap-1 text-[11px]">
                <Fingerprint className="size-3" />
                {info.liveVoiceMatching ? t("live.voiceMatchOn") : t("live.voiceMatchOff")}
              </span>
            )}
          </div>
          {speakers.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-1">
              {speakers.map((s) => (
                <button key={s.speakerLabel} onClick={() => setRelabel(s.speakerLabel)} className="rounded-full border border-paper-3 px-2 py-0.5 text-xs dark:border-ink-3" title={s.source === "voiceprint" && s.score != null ? t("live.matchScore", { score: s.score.toFixed(2) }) : undefined}>
                  {s.isSelf ? t("common.you") : s.displayName}
                  {s.source === "voiceprint" && <Fingerprint className="ml-1 inline size-3 text-emerald-600" />}
                </button>
              ))}
            </div>
          )}
          {cards.length === 0 ? (
            <p className="muted text-sm">{t("live.noCards")}</p>
          ) : (
            <ul className="space-y-3">
              {cards.map((c) => (
                <li key={c.id} className="surface p-3">
                  <div className="mb-1 flex items-center gap-2 text-xs font-medium">
                    <CardIcon type={c.type} />
                    <span className="muted uppercase tracking-wide">{t(`cards.${c.type}`)}</span>
                  </div>
                  <div className="text-sm font-medium">{c.title}</div>
                  <p className="mt-1 whitespace-pre-wrap text-sm">{c.body}</p>
                  {c.triggerSegmentId && (
                    <button className="muted mt-2 text-xs underline" onClick={() => jumpToSegment(c.triggerSegmentId!) || toast(t("live.lineNotFound"), "error")}>
                      {t("live.jumpToLine")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {pip.root && (
        <LivePipPanel
          root={pip.root}
          segments={segments}
          speakers={speakers}
          phase={phase}
          elapsed={elapsed}
          onPause={pause}
          onResume={resume}
          onBack={() => {
            window.focus();
            pip.close();
          }}
        />
      )}
      {relabel && (
        <SpeakerDialog
          open
          speakerLabel={relabel}
          currentName={relabelInfo?.name ?? relabel}
          currentRole={relabelInfo?.role ?? null}
          onClose={() => setRelabel(null)}
          onSave={saveRelabel}
        />
      )}
    </div>
  );
}

function PhaseBadge({ phase }: { phase: LivePhase | "idle" }) {
  const { t } = useTranslation();
  if (phase === "idle") return <Badge>{t("live.phase.idle")}</Badge>;
  const tone = phase === "live" ? "red" : phase === "calibrating" ? "amber" : phase === "paused" ? "blue" : "neutral";
  return (
    <Badge tone={tone}>
      {phase === "live" && <span className="size-1.5 animate-pulse rounded-full bg-red-500" />}
      {t(`live.phase.${phase}`)}
    </Badge>
  );
}

function PreStart({ meeting, browserAsr }: { meeting: MeetingDTO; browserAsr: boolean }) {
  const { t } = useTranslation();
  const tab = meeting.captureSource !== "mic";
  return (
    <div className="mx-auto max-w-lg space-y-4 py-10">
      <h2 className="text-lg font-semibold">{t("live.readyTitle")}</h2>
      <ol className="space-y-3 text-sm">
        {tab ? (
          <>
            <li className="flex gap-2">
              <MonitorSpeaker className="mt-0.5 size-4 shrink-0 text-slate-blue" /> {t("live.tipTab")}
            </li>
            <li className="flex gap-2">
              <Mic className="mt-0.5 size-4 shrink-0 text-slate-blue" /> {t("live.tipMicToo")}
            </li>
          </>
        ) : (
          <li className="flex gap-2">
            <Mic className="mt-0.5 size-4 shrink-0 text-slate-blue" /> {t("live.tipMic")}
          </li>
        )}
        <li className={cx("flex gap-2")}>
          <Fingerprint className="mt-0.5 size-4 shrink-0 text-slate-blue" /> {t("live.tipCalibrate")}
        </li>
      </ol>
      {browserAsr && <p className="rounded-md bg-amber/10 p-3 text-xs">{t("live.webSpeechNote")}</p>}
      <p className="muted text-xs">{t("newMeeting.consent")}</p>
    </div>
  );
}

function MetaPill({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md border border-paper-3 bg-white/60 px-2 text-xs dark:border-ink-3 dark:bg-ink-2/60">
      <span className="opacity-60">{icon}</span>
      <span className="muted">{label}</span>
      <span className="font-medium">{children}</span>
    </span>
  );
}
