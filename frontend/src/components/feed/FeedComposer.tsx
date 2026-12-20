import { useRef, useState } from "react";
import { isAxiosError } from "axios";
import { Button } from "@/components/ui/button";

export default function FeedComposer({
  label,
  submitLabel,
  maxLength,
  publish,
}: {
  label: string;
  submitLabel: string;
  maxLength: number;
  publish: (content: string, requestId: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const attempt = useRef<{ content: string; requestId: string }>(null);

  const submit = async () => {
    const content = draft.trim();
    if (!content || pending) return;
    setPending(true);
    setError("");
    try {
      if (attempt.current?.content !== content)
        attempt.current = { content, requestId: crypto.randomUUID() };
      await publish(content, attempt.current.requestId);
      setDraft("");
      attempt.current = null;
    } catch (failure) {
      const detail = isAxiosError<{ message: string }>(failure)
        ? failure.response?.data?.message
        : undefined;
      setError(
        typeof detail === "string" ? detail : "Couldn't publish. Try again.",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="block space-y-2 text-sm font-medium">
        <span>{label}</span>
        <textarea
          className="block min-h-21 w-full resize-y rounded-md border bg-background px-3 py-2 font-normal"
          value={draft}
          maxLength={maxLength}
          disabled={pending}
          onChange={(event) => setDraft(event.target.value)}
          required
        />
      </label>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={pending || !draft.trim()}>
        {pending ? "Publishing…" : submitLabel}
      </Button>
    </form>
  );
}
