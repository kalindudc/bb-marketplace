import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { OWN_WORDS, questionAnswer, questionAnswerLabel, type AnswerInput, type AskView, type QuestionAnswer, type Receipt } from "../core/ask.ts";
import { readViewValue, writeViewValue } from "./view-state.ts";

const scope = "tavern:view:batch-ask";
const draft = z.object({ step: z.int().nonnegative(), edits: z.array(questionAnswer.or(z.literal("")).nullable()) });
type Draft = z.output<typeof draft>;
const initial: Draft = { step: 0, edits: [] };
const keyOf = ({ id, version }: Pick<AskView, "id" | "version">) => `${id}:${version}`;
export const forgetBatchDraft = (ask: AskView) => writeViewValue(scope, keyOf(ask), "");

function readDraft(key: string, count: number): Draft {
  const raw = readViewValue(scope, key, "");
  if (!raw) return initial;
  try {
    const saved = draft.safeParse(JSON.parse(raw));
    if (saved.success && saved.data.step <= count) return saved.data;
  } catch { /* Ignore an invalid local draft. */ }
  return initial;
}

export function BatchAskSteps({ ask, blocked, submit, collapse }: {
  ask: AskView; blocked: boolean; submit: (answer: Extract<AnswerInput, { action: "batch" }>) => void; collapse: () => void;
}) {
  const questions = ask.questions!;
  const key = keyOf(ask);
  const [saved, setSaved] = useState(() => readDraft(key, questions.length));
  const change = (next: Draft) => { setSaved(next); writeViewValue(scope, key, JSON.stringify(next)); };
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const group = useId();
  const { step } = saved;
  useEffect(() => { if (moveFocus.current) { heading.current?.focus(); moveFocus.current = false; } }, [step]);
  const question = questions[step];
  const go = (index: number) => {
    if (index === step) return;
    moveFocus.current = true;
    change({ ...saved, step: index });
  };
  const choices = questions.map((row, i) => saved.edits[i] ?? ask.slackAnswers?.[i] ?? { action: "option" as const, option: row.recommendation });
  const picked = choices[step];
  const set = (answer: QuestionAnswer | "") => {
    const edits = questions.map((_, i) => i === step ? answer : saved.edits[i] ?? null);
    change({ ...saved, edits });
  };
  const ready = choices.every(choice => choice !== "");
  const wordChoice = picked === "" || picked?.action === "words";
  const review = step === questions.length;

  return <div className="tv-batch-steps" onKeyDown={event => {
    if (blocked || review || event.defaultPrevented || event.nativeEvent.isComposing || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input:not([type=radio]), [contenteditable]")) return;
    if (/^[1-3]$/.test(event.key) && Number(event.key) <= question.options.length) {
      event.preventDefault(); event.stopPropagation(); set({ action: "option", option: Number(event.key) });
    } else if (event.key === "Enter" && picked !== "" && !target.closest("button, a")) {
      event.preventDefault(); event.stopPropagation(); go(step + 1);
    }
  }}>
    <nav aria-label="Questions" className="tv-ask-actions">
      {questions.map(({ header }, i) => <button key={i} type="button" className="btn" aria-current={i === step ? "step" : undefined}
        aria-label={`Question ${i + 1}: ${header}`} onClick={() => go(i)}>{header}</button>)}
    </nav>
    <h4 ref={heading} tabIndex={-1} aria-keyshortcuts={review ? undefined : "1 2 3 Enter"}>{review ? `Review ${questions.length} answers` : `Question ${step + 1} of ${questions.length}`}</h4>
    {review ? <ol className="tv-batch-answers">{questions.map((row, i) => <li key={i}>
      <strong>{row.header}: {row.question}</strong>
      <div>{choices[i] === "" ? "Needs an answer" : questionAnswerLabel(row, choices[i] as QuestionAnswer)}</div>
    </li>)}</ol> : <>
      {question.why && <p>{question.why}</p>}
      {ask.slackAnswers?.[step] && saved.edits[step] == null && <p>From Slack. You can change this answer here.</p>}
      <fieldset className="tv-ask-options" disabled={blocked}>
        <legend>{question.question}</legend>
        {question.options.map(({ label, detail }, i) => <label key={i}>
          <input type="radio" name={group} checked={picked !== "" && picked.action === "option" && picked.option === i + 1}
            onChange={() => set({ action: "option", option: i + 1 })} />
          <span className="tv-option-number" aria-hidden="true">{i + 1}</span>
          <span className="tv-option-copy"><strong>{label}{question.recommendation === i + 1 && <>
            {" "}<span className="tv-option-check" aria-hidden="true">✓</span><span className="sr">(recommended)</span>
          </>}</strong><span className="tv-option-effect">{detail}</span></span>
        </label>)}
        <label><input type="radio" name={group} checked={picked !== "" && picked.action === "skip"} onChange={() => set({ action: "skip" })} />
          <strong>Skip</strong></label>
        <label><input type="radio" name={group} checked={wordChoice} onChange={() => set("")} /><strong>{OWN_WORDS}</strong></label>
      </fieldset>
      {wordChoice && <label className="tv-ask-note">Your answer
        <textarea rows={1} disabled={blocked} value={picked ? picked.action === "words" ? picked.text : "" : ""}
          onChange={event => set(event.currentTarget.value.trim() ? { action: "words", text: event.currentTarget.value } : "")} />
      </label>}
    </>}
    <div className="tv-ask-actions">
      <button type="button" className="btn" onClick={() => go(step - 1)} disabled={step === 0}>Back</button>
      {review ? <button type="button" className="btn pri" disabled={blocked || !ready}
        onClick={() => { if (ready && !blocked) submit({ action: "batch", answers: choices as QuestionAnswer[] }); }}>Submit all</button>
        : <button type="button" className="btn pri" disabled={blocked || picked === ""} onClick={() => go(step + 1)}>
          {step + 1 === questions.length ? "Review answers" : "Next"}
        </button>}
      <button type="button" className="btn ghost" onClick={collapse}>Not now</button>
    </div>
  </div>;
}

export function BatchReceipt({ answers }: { answers: NonNullable<Receipt["batch"]> }) {
  return <ol className="tv-batch-answers">{answers.map(({ header, question, answer }, i) => <li key={i}>
    <strong>{header}: {question}</strong><div>{answer}</div>
  </li>)}</ol>;
}
