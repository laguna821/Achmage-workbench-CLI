import { withParticle } from "@workbench/contracts";
import { useCallback, useEffect, useState, type ImgHTMLAttributes } from "react";
import { Lightbox } from "./Attachments.tsx";
import type { Components } from "react-markdown";
import { ASPECT_LABEL, DRAW_ENGINE_LABEL, FLOW_LAYER_NOTES, FLOW_URL, IMAGE_ASPECTS, PROVIDER_LABEL, dirOf, markdownImageLink, relativePath, resolveDrawEngine, resolvePath, type DrawEngine, type DrawEngineView, type ImageInfo, type ImageItem, type ImageMore, type ImageTemplates, type Provider, type Session, type Work } from "@workbench/contracts";
import { newRequestId, statusText } from "../format.ts";
import { copyText, currentDoc, drawImage, importLayer, pickDrawEngine, putInDoc, refreshDrawEngines, saveTemplates, stopSession, useDocVersion, useDrawEngines, usePicture, useTemplates, type DrawChoice } from "../imagegen.ts";
import type { State } from "../state.ts";
import { useDocs } from "./DocCards.tsx";
import { EngineMark } from "./EngineMark.tsx";
import { Icon } from "./Icon.tsx";
import { Popover } from "./Popover.tsx";
import "../styles/imagegen.css";

// "그림": the pill under the input that turns the next request into a drawing (GPT Image through
// Codex), the cards pictures appear as in conversations, and pictures inside Markdown previews.

const firstLine = (text: string) => (text.split("\n").find((line) => line.trim()) ?? "").trim();

/** The Codex sessions of a work a drawing can go through, oldest first. */
function codexSessions(state: State, workId: string) {
  return Object.values(state.sessions)
    .filter((session) => session.workId === workId && session.provider === "codex" && !session.archivedAt)
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Who draws, in words (always ending in "대화", so "가" fits): this one, or a drawing conversation of the work. */
function drawerLabel(state: State, provider: Provider, via: string | null, engine: DrawEngine | null = "codex") {
  const label = engine ? PROVIDER_LABEL[engine] : "그림";
  if (via === "new") return `새 ${label} 대화`;
  if (via) return `「${state.sessions[via]?.purpose ?? "?"}」 ${label} 대화`;
  return provider !== engine ? `이 작업의 ${label} 그림 대화` : `이 ${label} 대화`;
}

/** (0.6.3 G3) The engine that draws this request: the switch's, else what the setting says for this conversation (null: asked on the card). */
function drawingEngine(view: DrawEngineView | null, provider: Provider, chosen: DrawEngine | null): DrawEngine | null {
  if (chosen) return chosen;
  if (!view) return provider === "gemini" ? "gemini" : "codex";
  const resolved = resolveDrawEngine(view.setting, provider, view.able);
  return "engine" in resolved ? resolved.engine : "unavailable" in resolved ? resolved.unavailable : null;
}

/** (0.6.3) The switch's drawing conversation goes with the request only when Codex draws it (it lists Codex conversations). */
export function requestVia(draw: DrawState, view: DrawEngineView | null, provider: Provider): string | null {
  return drawingEngine(view, provider, draw.engine) === "codex" ? draw.via : null;
}

/** `engine`: (0.6.3 G3) this request's engine from the switch; null follows 설정 › 그림을 그릴 엔진. */
export type DrawState = { on: boolean; choice: DrawChoice; via: string | null; engine: DrawEngine | null };

/**
 * "그림" in the composer's left slot. On, the next request is drawn with GPT Image through Codex
 * (then it turns off again; the template and shape are remembered). In a Claude conversation the
 * work's Codex session draws, and the picture still shows here. (0.6.2) Asked in words, every
 * engine draws too (Claude and Gemini with workbench-draw): the switch is for choosing up front.
 */
export function DrawPill({
  state,
  work,
  session,
  provider,
  value,
  onChange,
}: {
  state: State;
  work: Work;
  session: Session | null;
  /** The engine of the conversation (or the one a new conversation starts with). */
  provider: Provider;
  value: DrawState;
  onChange: (next: DrawState) => void;
}) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    setManaging(false);
  }, []);
  const templates = useTemplates();
  const template = templates?.templates.find((entry) => entry.id === value.choice.templateId) ?? null;
  const engines = useDrawEngines();
  useEffect(() => { if (open) void refreshDrawEngines(); }, [open]);
  const codex = state.providers.codex;
  // Nobody can draw (설정 › 그림을 그릴 엔진 knows both engines; before it answers, as 0.6.2: Codex).
  const unavailable = engines ? !engines.able.gemini && !engines.able.codex : codex ? codex.installed === false || codex.imageGeneration === false : false;
  const engine = drawingEngine(engines, provider, value.engine);
  const resolved = engines ? resolveDrawEngine(engines.setting, provider, engines.able) : null;
  const followWord = !resolved ? "설정대로" : "engine" in resolved ? `설정대로 · ${PROVIDER_LABEL[resolved.engine]}` : "ask" in resolved ? "설정대로 · 처음에 물음" : "unavailable" in resolved ? `설정대로 · ${PROVIDER_LABEL[resolved.unavailable]}(지금 못 씀)` : "설정대로";
  const others = codexSessions(state, work.id).filter((entry) => entry.id !== session?.id && entry.workspaceId === (session?.workspaceId ?? work.defaultWorkspaceId));
  const rows = [{ id: null as string | null, name: "없음", prompt: "", mine: false }, ...(templates?.templates ?? []).map((entry) => ({ id: entry.id as string | null, name: entry.name, prompt: entry.prompt, mine: !entry.builtIn }))];
  const set = (patch: Partial<DrawState>) => onChange({ ...value, ...patch });
  const choose = (patch: Partial<DrawChoice>) => onChange({ ...value, on: true, choice: { ...value.choice, ...patch } });
  return (
    <div className="anchor">
      <button
        type="button"
        className={`plain-select feature-pill draw-pill${value.on ? " on" : ""}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        title={value.on ? `다음 요청을 그림으로 그립니다 · ${drawerLabel(state, provider, value.via, engine)}` : "그림 그리기 · 말로 그려 달라고 해도 그립니다"}
      >
        <Icon name="image" size={14} />
        <span className="pill-label">그림</span>
        {value.on && template ? <span className="draw-pill-template"> · {template.name}</span> : null}
      </button>
      <Popover open={open} onClose={close} placement="above" align="left" className="draw-menu">
        {managing ? (
          <TemplateManager templates={templates} onBack={() => setManaging(false)} />
        ) : (
          <>
            <div className="menu-label">그림{engine ? ` · ${DRAW_ENGINE_LABEL[engine]}` : ""}</div>
            <label className={`draw-switch${value.on ? " on" : ""}`}>
              <input type="checkbox" role="switch" checked={value.on} disabled={unavailable} onChange={(event) => set({ on: event.target.checked })} />
              <span className="draw-switch-track" aria-hidden />
              <span>다음 요청을 그림으로</span>
            </label>
            {unavailable ? (
              <div className="draw-note warn">지금 그림을 그릴 수 있는 엔진이 없습니다. 설정 › AI 엔진에서 Codex나 Gemini를 설치하고 로그인해 주세요(Gemini는 사용을 켜야 합니다).</div>
            ) : (
              <div className="draw-note draw-words">말로 「그려 줘」라고 해도 그립니다. 이 스위치는 템플릿·비율을 미리 고를 때 씁니다.</div>
            )}
            <div className="menu-label draw-label">
              템플릿
              <button type="button" className="link" onClick={() => setManaging(true)}>
                관리
              </button>
            </div>
            <div className="draw-templates" role="radiogroup" aria-label="템플릿">
              {rows.map((entry) => (
                <button
                  key={entry.id ?? "none"}
                  type="button"
                  role="radio"
                  aria-checked={value.choice.templateId === entry.id}
                  className={`draw-template${value.choice.templateId === entry.id ? " active" : ""}${entry.mine ? " mine" : ""}`}
                  title={entry.prompt ? `${entry.mine ? "내 템플릿 · " : ""}${entry.prompt}` : "템플릿 없이 적은 그대로 그립니다"}
                  onClick={() => choose({ templateId: entry.id })}
                >
                  {entry.name}
                </button>
              ))}
            </div>
            <div className="menu-label">비율</div>
            <div className="segmented small draw-aspect" role="radiogroup" aria-label="비율">
              {IMAGE_ASPECTS.map((aspect) => (
                <button key={aspect} type="button" role="radio" aria-checked={value.choice.aspect === aspect} className={value.choice.aspect === aspect ? "active" : ""} onClick={() => choose({ aspect })}>
                  {ASPECT_LABEL[aspect]}
                </button>
              ))}
            </div>
            <label className="draw-check">
              <input type="checkbox" checked={value.choice.transparent} onChange={(event) => choose({ transparent: event.target.checked })} /> 투명 배경
            </label>
            <div className="menu-divider" />
            {/* (0.6.3 G3) This request's engine: as 설정 › 그림을 그릴 엔진 says, or one of the two for this picture only. */}
            <div className="menu-label">그릴 엔진</div>
            <div className="segmented small draw-engine" role="radiogroup" aria-label="그릴 엔진">
              {([[null, followWord], ["gemini", "Gemini"], ["codex", "Codex"]] as const).map(([choice, word]) => (
                <button key={choice ?? "setting"} type="button" role="radio" aria-checked={value.engine === choice} className={value.engine === choice ? "active" : ""}
                  disabled={Boolean(choice && engines && !engines.able[choice])} title={choice && engines?.why[choice] ? engines.why[choice] : undefined}
                  onClick={() => set({ engine: choice, via: choice === "gemini" ? null : value.via })}>
                  {word}
                </button>
              ))}
            </div>
            {engine && engine !== provider ? (
              <div className="draw-note">
                <EngineMark provider={engine} size={13} /> {provider === "claude" ? "Claude는 그림을 그리지 못해 " : ""}<strong>{drawerLabel(state, provider, value.via, engine)}</strong>가 그립니다. 그림은 이 대화에 보입니다. {PROVIDER_LABEL[engine]}는 이 대화 내용을 모르니 그릴 것을 구체적으로 적어 주세요.
              </div>
            ) : null}
            {engine === "codex" ? <><div className="menu-label">그릴 대화</div>
            <div className="draw-sessions" role="radiogroup" aria-label="그릴 대화">
              <button type="button" role="radio" aria-checked={!value.via} className={`menu-item${!value.via ? " active" : ""}`} onClick={() => set({ via: null })}>
                <span className="menu-item-label">{provider !== "codex" ? "자동 · 그림 대화" : "이 대화"}</span>
                <span className="menu-item-hint">{provider !== "codex" ? "없으면 만듦" : session ? statusText(session) : "새 대화"}</span>
              </button>
              {others.map((entry) => (
                <button key={entry.id} type="button" role="radio" aria-checked={value.via === entry.id} className={`menu-item${value.via === entry.id ? " active" : ""}`} onClick={() => set({ via: entry.id })}>
                  <span className="menu-item-label">
                    <EngineMark provider="codex" size={13} /> {entry.purpose}
                  </span>
                  <span className="menu-item-hint">{statusText(entry)}</span>
                </button>
              ))}
              <button type="button" role="radio" aria-checked={value.via === "new"} className={`menu-item${value.via === "new" ? " active" : ""}`} onClick={() => set({ via: "new" })}>
                <span className="menu-item-label">새 Codex 대화</span>
              </button>
            </div></> : null}
          </>
        )}
      </Popover>
    </div>
  );
}

/** The user's own templates and the rules added to every drawing ("템플릿·규칙 관리"). */
function TemplateManager({ templates, onBack }: { templates: ImageTemplates | null; onBack: () => void }) {
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [rules, setRules] = useState(templates?.rules ?? "");
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setRules(templates?.rules ?? ""), [templates?.rules]);
  const mine = templates?.templates.filter((template) => !template.builtIn) ?? [];
  const save = async (next: ImageTemplates, done: string) => {
    try {
      await saveTemplates(next);
      setNote(done);
      return true;
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
      return false;
    }
  };
  if (!templates) return <div className="menu-label">불러오는 중…</div>;
  return (
    <div className="draw-manager">
      <button type="button" className="text-button" onClick={onBack}>
        <Icon name="arrowLeft" size={14} /> 템플릿·규칙
      </button>
      <div className="menu-label">내 템플릿 · 그림 요청 앞에 붙습니다</div>
      {mine.length ? (
        mine.map((template) => (
          <div key={template.id} className="draw-mine" title={template.prompt}>
            <span className="draw-mine-name">{template.name}</span>
            <button type="button" className="link danger" onClick={() => void save({ ...templates, templates: templates.templates.filter((entry) => entry.id !== template.id) }, `${withParticle(`「${template.name}」`, "을/를")} 지웠습니다.`)}>
              지우기
            </button>
          </div>
        ))
      ) : (
        <div className="draw-note">아직 없습니다. 스타일·색·형식을 적어 두면 그림마다 앞에 붙습니다.</div>
      )}
      <form
        className="draw-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim() || !prompt.trim()) return;
          void save({ ...templates, templates: [...templates.templates, { id: "", name: name.trim(), prompt: prompt.trim() }] }, `${withParticle(`「${name.trim()}」`, "을/를")} 더했습니다.`).then((ok) => {
            if (ok) {
              setName("");
              setPrompt("");
            }
          });
        }}
      >
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="이름 (예: 강의 슬라이드)" maxLength={40} aria-label="템플릿 이름" />
        <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={3} placeholder="스타일·색·형식 (예: 16:9 slide illustration, calm colors, no text)" aria-label="템플릿 내용" />
        <button type="submit" className="button small" disabled={!name.trim() || !prompt.trim()}>
          템플릿 더하기
        </button>
      </form>
      <div className="menu-label">항상 붙일 규칙 · 모든 그림 끝에</div>
      <form
        className="draw-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ ...templates, rules }, "규칙을 저장했습니다.");
        }}
      >
        <textarea value={rules} onChange={(event) => setRules(event.target.value)} rows={2} placeholder="예: No text inside the image. No watermark." aria-label="항상 붙일 규칙" />
        <button type="submit" className="button small" disabled={rules === templates.rules}>
          규칙 저장
        </button>
      </form>
      {note ? <div className="draw-note">{note}</div> : null}
    </div>
  );
}

/** Above the input while drawing is on: what will be drawn how, and by whom. */
export function DrawChip({ state, provider, value, onClear }: { state: State; provider: Provider; value: DrawState; onClear: () => void }) {
  const templates = useTemplates();
  const engine = drawingEngine(useDrawEngines(), provider, value.engine);
  const template = templates?.templates.find((entry) => entry.id === value.choice.templateId);
  const detail = [template?.name, value.choice.aspect !== "auto" ? ASPECT_LABEL[value.choice.aspect] : null, value.choice.transparent ? "투명 배경" : null].filter(Boolean).join(" · ");
  return (
    <span className="draw-chip">
      <Icon name="image" size={12} /> 그림{detail ? ` · ${detail}` : ""}
      {engine && (engine !== provider || (value.via && engine === "codex")) ? (
        <span className="draw-chip-via">
          <EngineMark provider={engine} size={12} /> {withParticle(drawerLabel(state, provider, engine === "codex" ? value.via : null, engine), "이/가")} 그리고, 그림은 이 대화에 보입니다
        </span>
      ) : null}
      <button type="button" onClick={onClear} aria-label="그림 끄기" title="그림 끄기">
        <Icon name="x" size={11} />
      </button>
    </span>
  );
}

/**
 * A picture in a conversation: drawing (who draws, "멈춤"), drawn (the picture, "열기", "경로
 * 복사", "현재 문서에 넣기", "다시 그리기"), or failed (why, "다시 그리기").
 */
export function ImageCard({ item, viewer }: { item: ImageItem; viewer: string }) {
  const { state, actions } = useDocs();
  useDocVersion();
  const info = item.image;
  const picture = usePicture(info.status === "done" ? info.workId : null, info.relPath ?? info.path, info.workspaceId);
  const [viewing, setViewing] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  useEffect(() => setImageFailed(false), [picture.url]);
  const [note, setNote] = useState<string | null>(null);
  const drawer = state.sessions[info.drawSessionId];
  const origin = state.sessions[info.originSessionId];
  const docId = currentDoc(info.workId);
  const doc = docId ? state.artifacts[docId] : undefined;
  const target = doc && doc.format === "markdown" && doc.workId === info.workId ? doc : undefined;
  const say = (text: string) => {
    setNote(text);
    window.setTimeout(() => setNote((current) => (current === text ? null : current)), 2600);
  };
  const again = async () => {
    try {
      await drawImage(info.originSessionId, {
        requestId: newRequestId(),
        brief: info.brief,
        templateId: info.templateId ?? null,
        aspect: info.aspect,
        transparent: info.transparent,
        via: info.drawSessionId !== info.originSessionId ? info.drawSessionId : null,
      });
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
    }
  };
  const shape = info.aspect === "landscape" ? "3 / 2" : info.aspect === "portrait" ? "2 / 3" : "1 / 1";
  // (0.6.2) Waiting for an earlier picture of the same drawing session: not drawing yet, and nothing of its own to stop.
  const waiting = info.status === "drawing" && info.queued === true;
  // (0.6.3) Gemini (agy's own image subagent) or Codex (GPT Image): the model itself is never named.
  const gemini = info.engine === "gemini";
  // (0.6.3 G3) Waiting for the person to pick the engine (both can draw, or the set one cannot now).
  const pick = info.status === "drawing" ? info.pick : undefined;
  const status = pick ? "그릴 엔진을 골라 주세요" : info.status === "drawing" ? (waiting ? "앞선 그림을 기다리는 중…" : drawer?.status === "awaitingApproval" ? `${PROVIDER_LABEL[drawer.provider]} 대화가 승인을 기다립니다` : "그리는 중…") : info.status === "failed" ? "그리지 못했습니다" : "그림";
  const meta = [gemini ? "Gemini가 그림" : null, info.more?.length ? `그림 ${info.more.length + 1}장` : null, info.template, info.aspect !== "auto" ? ASPECT_LABEL[info.aspect] : null, info.transparent ? "투명" : null, info.width ? `${info.width}×${info.height}` : null].filter(Boolean).join(" · ");
  return (
    <figure className={`image-card status-${info.status}`} data-image-id={info.id}>
      <div className="image-card-head">
        <Icon name="image" size={14} />
        <span className="image-card-status">{status}</span>
        {meta ? <span className="image-card-meta">{meta}</span> : null}
      </div>
      {info.status === "done" ? (
        <button type="button" className="image-card-picture" onClick={() => picture.url && setViewing(true)} title="크게 보기" aria-label={`${firstLine(info.brief)} 크게 보기`} aria-haspopup="dialog" disabled={!picture.url || imageFailed}>
          {picture.url && !imageFailed ? <img src={picture.url} alt={info.brief} onError={() => setImageFailed(true)} decoding="async" /> : <span className="image-card-wait" role={picture.error || imageFailed ? "alert" : "status"}>{picture.error ?? (imageFailed ? "그림을 표시하지 못했습니다. 원본 파일을 확인해 주세요." : "그림을 불러오는 중…")}</span>}
        </button>
      ) : pick ? (
        <div className="image-card-pick" role="group" aria-label="그릴 엔진 고르기">
          <p>{pick.why === "ask"
            ? "이 그림을 어느 엔진으로 그릴까요? 고른 엔진은 이 대화 엔진의 그림 엔진으로 기억합니다(설정 › AI 엔진 › 그림에서 바꿀 수 있습니다)."
            : `설정한 그림 엔진(${pick.wanted ? DRAW_ENGINE_LABEL[pick.wanted] : "?"})을 지금 쓸 수 없습니다${pick.detail ? `: ${pick.detail}` : "."}${pick.engines.length ? ` 이번 그림만 ${DRAW_ENGINE_LABEL[pick.engines[0]!]}로 그릴까요?` : ""}`}</p>
          <div className="image-card-actions">
            {pick.engines.map((engine) => (
              <button key={engine} type="button" className="button small" onClick={() => void pickDrawEngine(info.id, engine).catch((error: Error) => say(error.message))}>
                {DRAW_ENGINE_LABEL[engine]}로 그리기
              </button>
            ))}
          </div>
        </div>
      ) : info.status === "drawing" ? (
        <div className="image-card-wait drawing" style={{ aspectRatio: shape }} role="status" aria-label={waiting ? "앞선 그림을 기다리는 중" : "그림을 그리는 중"}>
          <span className="spinner" /> {waiting ? "차례를 기다림" : gemini ? "Gemini" : "GPT Image"}
        </div>
      ) : (
        <div className="image-card-error" role="alert">{info.error ?? "그리지 못했습니다."}</div>
      )}
      {info.status === "done" && info.more?.length ? <MorePictures info={info} /> : null}
      {info.status === "done" && info.layers?.length ? <Layers info={info} /> : null}
      <figcaption className="image-card-brief" title={info.revisedPrompt ? `그린 프롬프트: ${info.revisedPrompt}` : info.prompt}>
        {info.brief}
      </figcaption>
      {info.drawSessionId !== viewer && drawer ? (
        <div className="image-card-via">
          <EngineMark provider={drawer.provider} size={13} /> 「{drawer.purpose}」 {PROVIDER_LABEL[drawer.provider]} 대화가 그림
          <button type="button" className="link" onClick={() => actions.openSession(drawer.id)}>
            대화 열기
          </button>
        </div>
      ) : info.originSessionId !== viewer && origin ? (
        <div className="image-card-via">
          <EngineMark provider={origin.provider} size={13} /> 「{origin.purpose}」 대화에서 요청한 그림
          <button type="button" className="link" onClick={() => actions.openSession(origin.id)}>
            대화 열기
          </button>
        </div>
      ) : null}
      <div className="image-card-actions">
        {info.status === "done" && info.path ? (
          <>
            <button type="button" className="button small" onClick={() => picture.url && setViewing(true)} disabled={!picture.url}>
              열기
            </button>
            <button type="button" className="button small" onClick={() => void copyText(info.path!).then(() => say("경로를 복사했습니다."))}>
              경로 복사
            </button>
            <button
              type="button"
              className="button small"
              disabled={!target}
              title={target ? `「${target.name}」의 커서 자리에 넣습니다` : "마크다운 문서를 한 번 열면 그 문서에 넣을 수 있습니다"}
              onClick={() => {
                if (!target) return;
                const block = markdownImageLink(firstLine(info.brief), relativePath(dirOf(target.path), info.path!));
                if (putInDoc(target.id, block) === "queued") actions.openArtifact(target.id);
                say(`「${target.name}」에 넣었습니다.`);
              }}
            >
              현재 문서에 넣기
            </button>
            {/* (0.6.3 G4) Layers are made in Flow by the person (no API); the files come back here. */}
            {actions.openWeb ? (
              <button type="button" className="button small" title="Flow를 앱 안 웹 탭으로 엽니다. 레이어 나누기(Image Extract)는 Flow에서 직접 합니다." onClick={() => actions.openWeb!(FLOW_URL, info.workId)}>
                Flow에서 열기
              </button>
            ) : null}
            <label className="button small image-card-layers-pick" title="Flow에서 내려받은 레이어 PNG 묶음이나 SVG를 골라 이 그림 옆 폴더로 가져옵니다">
              레이어 가져오기…
              <input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={(event) => {
                const files = [...(event.target.files ?? [])];
                event.target.value = "";
                void (async () => {
                  let added = 0;
                  for (const file of files) {
                    try { await importLayer(info.id, file); added += 1; } catch (error) { say(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); return; }
                  }
                  if (added) say(`레이어 ${added}장을 가져왔습니다.`);
                })();
              }} />
            </label>
          </>
        ) : null}
        {info.status === "drawing" && drawer && !waiting && !pick ? (
          <button type="button" className="button small" onClick={() => void stopSession(drawer.id).catch((error: Error) => say(error.message))}>
            멈춤
          </button>
        ) : null}
        {info.status !== "drawing" ? (
          <button type="button" className="text-button" onClick={() => void again()} title="같은 요청·템플릿으로 한 장 더">
            <Icon name="refresh" size={13} /> 다시 그리기
          </button>
        ) : null}
        {note ? <span className="image-card-note" role="status">{note}</span> : null}
      </div>
      {viewing && picture.url ? <Lightbox pictures={[{ kind: "file", id: info.id, name: (info.relPath ?? info.path ?? firstLine(info.brief)).split(/[\\/]/).pop() || "그림", url: picture.url, path: info.path ?? null, ...(info.width ? { detail: `${info.width}×${info.height}` } : {}) }]} index={0} onSelect={() => undefined} onClose={() => setViewing(false)} /> : null}
    </figure>
  );
}

/** (0.6.3 G4) Layers brought back from Flow, side by side: raster ones as pictures, SVG ones by name (never shown inline). */
function Layers({ info }: { info: ImageInfo }) {
  return (
    <div className="image-card-layers">
      <div className="image-card-more" role="list" aria-label={`레이어 ${info.layers!.length}장`}>
        {info.layers!.map((layer) => layer.kind === "raster"
          ? <MorePicture key={layer.path} info={info} more={{ path: layer.path, relPath: layer.relPath, width: layer.width, height: layer.height, bytes: 0 }} />
          : <div key={layer.path} role="listitem" className="image-card-more-item image-card-svg" title={layer.relPath}><span>SVG</span><span>{layer.name}</span></div>)}
      </div>
      {FLOW_LAYER_NOTES.map((line) => <p key={line} className="image-card-note-line">{line}</p>)}
    </div>
  );
}

/** (0.6.3) A bundle card's further pictures (a turn's fifth onward), side by side; each opens large. */
function MorePictures({ info }: { info: ImageInfo }) {
  return (
    <div className="image-card-more" role="list" aria-label={`그림 ${info.more!.length}장 더`}>
      {info.more!.map((more) => <MorePicture key={more.path} info={info} more={more} />)}
    </div>
  );
}

function MorePicture({ info, more }: { info: ImageInfo; more: ImageMore }) {
  const picture = usePicture(info.workId, more.relPath || more.path, info.workspaceId);
  const [viewing, setViewing] = useState(false);
  const name = (more.relPath || more.path).split(/[\\/]/).pop() || "그림";
  return (
    <div role="listitem" className="image-card-more-item">
      <button type="button" className="image-card-picture small" onClick={() => picture.url && setViewing(true)} disabled={!picture.url} title={`${name} 크게 보기`} aria-label={`${name} 크게 보기`} aria-haspopup="dialog">
        {picture.url ? <img src={picture.url} alt={name} decoding="async" /> : <span className="image-card-wait" role={picture.error ? "alert" : "status"}>{picture.error ?? "그림을 불러오는 중…"}</span>}
      </button>
      {viewing && picture.url ? <Lightbox pictures={[{ kind: "file", id: `${info.id}:${name}`, name, url: picture.url, path: more.path, ...(more.width ? { detail: `${more.width}×${more.height}` } : {}) }]} index={0} onSelect={() => undefined} onClose={() => setViewing(false)} /> : null}
    </div>
  );
}

/** A picture a Markdown document links to, read from the work folder (relative to the document). */
function DocPicture({ workId, docDir, src, alt, ...rest }: { workId: string; docDir: string } & ImgHTMLAttributes<HTMLImageElement>) {
  const raw = String(src ?? "");
  const external = /^(https?:|data:|blob:)/i.test(raw);
  let path: string | null = null;
  if (!external && raw) {
    try {
      path = resolvePath(docDir, decodeURI(raw));
    } catch {
      path = resolvePath(docDir, raw);
    }
  }
  const picture = usePicture(external ? null : workId, path);
  if (external) return <img src={raw} alt={alt} {...rest} />;
  if (picture.url) return <img src={picture.url} alt={alt} {...rest} />;
  return <span className="doc-picture-missing">{picture.error ? `그림을 열 수 없습니다: ${raw}` : alt}</span>;
}

/** Markdown components that show a document's pictures from its work folder. */
export function docPictureComponents(base: Components, workId: string, docPath: string): Components {
  const docDir = dirOf(docPath);
  return {
    ...base,
    img: (props) => {
      const { node, ...rest } = props;
      void node;
      return <DocPicture workId={workId} docDir={docDir} {...rest} />;
    },
  };
}
