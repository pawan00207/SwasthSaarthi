"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { ExternalLink, MapPin } from "lucide-react";

const careOptions = [
  {
    heading: "Emergency help now",
    description: "For serious signs such as trouble breathing, chest pain, or someone being unconscious.",
    href: "tel:112",
    action: "Call 112 in India",
    color: "border-red-300 bg-red-50 text-red-950",
  },
  {
    heading: "Speak to a clinician",
    description: "If symptoms are getting worse, keep coming back, or you are unsure how soon you need care.",
    href: "/consult",
    action: "View consultations",
    color: "border-amber-300 bg-amber-50 text-amber-950",
  },
  {
    heading: "Prepare for a visit",
    description: "Write down when symptoms started and what changed. If you are under 18, tell a parent or trusted adult.",
    color: "border-teal-300 bg-teal-50 text-teal-950",
  },
];

function renderFormattedInline(line) {
  const parts = String(line || "").split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function MapsGroundedReply({ text, groundingLinks = [] }) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^[-*_]{3,}$/.test(line));

  return (
    <div className="space-y-2">
      <div className="space-y-1.5 text-slate-900">
        {lines.map((line, idx) => {
          const isBullet = /^[-*•]\s+/.test(line);
          const clean = line.replace(/^[-*•#]+\s*/, "");
          if (isBullet) {
            return (
              <p key={idx} className="pl-3 before:mr-1.5 before:content-['•']">
                {renderFormattedInline(clean)}
              </p>
            );
          }
          if (line.startsWith("#")) {
            return (
              <p key={idx} className="font-bold text-teal-950">
                {renderFormattedInline(clean)}
              </p>
            );
          }
          return <p key={idx}>{renderFormattedInline(line)}</p>;
        })}
      </div>

      {groundingLinks.length > 0 && (
        <div className="mt-2 rounded-lg border border-teal-200 bg-white p-2.5">
          <p className="text-xs font-bold uppercase tracking-wide text-teal-900">
            Verified Google Maps Places
          </p>
          <ul className="mt-1.5 space-y-2">
            {groundingLinks.map((link) => (
              <li key={link.uri} className="text-xs">
                <a
                  href={link.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-teal-800 underline hover:text-teal-950"
                >
                  <span>{link.title || "View on Google Maps"}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
                {Array.isArray(link.reviewSnippets) && link.reviewSnippets.length > 0 && (
                  <p className="mt-0.5 text-[11px] text-slate-600">
                    “{link.reviewSnippets[0]}”
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-3 pt-1 text-xs">
        <a className="font-semibold text-red-900 underline" href="tel:112">
          Emergency: call 112
        </a>
        <a className="font-semibold text-teal-900 underline" href="/route">
          Open route planner
        </a>
      </div>
    </div>
  );
}

function CareOptions() {
  return (
    <section aria-label="Care options by urgency">
      <h3 className="font-bold text-teal-950">Care options by urgency</h3>
      <ol className="mt-2 space-y-2">
        {careOptions.map(({ heading, description, href, action, color }) => (
          <li key={heading} className={`rounded-lg border-l-4 p-3 ${color}`}>
            <h4 className="font-semibold">{heading}</h4>
            <p className="mt-1">{description}</p>
            {href && <a className="mt-1 inline-flex min-h-9 items-center font-semibold underline" href={href}>{action}</a>}
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function SaarthiChat() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [userLocation, setUserLocation] = useState(null);
  const [locStatus, setLocStatus] = useState("");
  const [messages, setMessages] = useState([
    { role: "assistant", text: "Namaste! I am Saarthi AI. Ask about nearby hospitals, schemes, bed access, reports, or booking support." },
  ]);
  const [loading, setLoading] = useState(false);

  const logRef = useRef(null);

  useEffect(() => {
    const log = logRef.current;
    const latest = log?.lastElementChild;
    if (latest) log.scrollTop += latest.getBoundingClientRect().top - log.getBoundingClientRect().top - 12;
  }, [open, messages, loading]);

  function attachLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLocStatus("Location unavailable");
      return;
    }
    setLocStatus("Locating...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserLocation({
          latitude: Number(pos.coords.latitude.toFixed(5)),
          longitude: Number(pos.coords.longitude.toFixed(5)),
        });
        setLocStatus("GPS attached");
      },
      () => setLocStatus("Location denied"),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }

  async function sendMessage(text, modeOverride = null) {
    const clean = text.trim();
    if (!clean || loading) return;
    setInput("");
    setMessages((items) => [...items, { role: "user", text: clean }]);
    setLoading(true);
    try {
      const response = await fetch("/api/saarthi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: clean,
          ...(modeOverride ? { mode: modeOverride } : {}),
          ...(userLocation ? { location: userLocation } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Saarthi AI is unavailable.");
      setMessages((items) => [
        ...items,
        {
          role: "assistant",
          text: data.reply,
          kind: data.kind,
          action: data.action,
          steps: data.steps,
          groundingLinks: data.groundingLinks || [],
        },
      ]);
    } catch (error) {
      setMessages((items) => [
        ...items,
        { role: "assistant", text: error.message || "Saarthi AI could not respond right now. Please try again." },
      ]);
    } finally {
      setLoading(false);
    }
  }

  function send(event) {
    event.preventDefault();
    sendMessage(input);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="site-utility-action fixed bottom-5 right-5 z-40 min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-teal-900 shadow-md hover:bg-teal-50"
        aria-expanded={open}
        aria-controls="saarthi-chat"
      >
        Saarthi AI
      </button>
      {open && (
        <section
          id="saarthi-chat"
          aria-label="Saarthi AI chatbot"
          className="fixed bottom-20 right-5 z-40 flex h-[min(560px,calc(100dvh-104px))] w-[min(440px,calc(100vw-40px))] flex-col rounded-xl border border-slate-300 bg-white shadow-lg"
        >
          <div className="flex items-center justify-between gap-2 rounded-t-xl border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <span className="font-semibold text-teal-950">Saarthi AI</span>
            <button
              type="button"
              onClick={attachLocation}
              className="inline-flex min-h-[30px] items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-teal-900 hover:bg-teal-50"
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{locStatus || "Use my location"}</span>
            </button>
          </div>
          <div ref={logRef} className="flex-1 space-y-3 overflow-y-auto p-4" role="log" aria-live="polite">
            {messages.map((message, index) => (
              <div key={`${message.role}-${index}`}
                className={`break-words rounded-lg px-3 py-2 text-sm ${message.role === "user" ? "ml-8 bg-teal-100" : "bg-slate-100"}`}>
                {message.steps?.length ? (
                  <section aria-label="Symptom-specific next steps">
                    <h3 className="font-bold text-teal-950">{message.text} · what to do next</h3>
                    <ol className="mt-2 list-decimal space-y-2 pl-5">
                      {message.steps.map((step) => <li key={step}>{step}</li>)}
                    </ol>
                    <div className="mt-2 flex flex-wrap gap-x-4">
                      <a className="inline-flex min-h-9 items-center font-semibold text-red-900 underline" href="tel:112">Emergency: call 112 in India</a>
                      <a className="inline-flex min-h-9 items-center font-semibold text-teal-900 underline" href="/consult">View consultations</a>
                    </div>
                  </section>
                ) : message.kind === "maps_grounded" ? (
                  <MapsGroundedReply text={message.text} groundingLinks={message.groundingLinks} />
                ) : message.kind === "care" ? (
                  <><p className="mb-3">{message.text}</p><CareOptions /></>
                ) : message.action ? (
                  <a className="inline-flex min-h-9 items-center font-semibold text-teal-900 underline" href={message.action.href}>
                    {message.action.label}
                  </a>
                ) : <p>{message.text}</p>}
              </div>
            ))}
            {loading && <p className="mr-8 rounded-lg bg-slate-100 px-3 py-2 text-sm">Saarthi AI is thinking...</p>}
          </div>
          <div className="flex flex-wrap gap-1.5 border-t border-slate-100 bg-slate-50 px-3 py-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => sendMessage("Find emergency hospitals near AIIMS New Delhi", "maps_grounding")}
              className="rounded border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-900 hover:bg-teal-50 disabled:opacity-50"
            >
              Find hospitals nearby
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => sendMessage("Browse government health schemes")}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              Browse schemes
            </button>
          </div>
          <form onSubmit={send} className="flex gap-2 border-t p-3">
            <label className="sr-only" htmlFor="saarthi-message">Message Saarthi AI</label>
            <input
              id="saarthi-message"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              className="min-w-0 flex-1 rounded border px-3 py-2"
              placeholder="Ask about nearby hospitals, symptoms, or services"
            />
            <button className="rounded bg-teal-800 px-4 py-2 text-white" disabled={loading}>Send</button>
          </form>
        </section>
      )}
    </>
  );
}
