import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateContentMock = vi.fn();

vi.mock("@google/genai", () => ({
  GoogleGenAI: class MockGoogleGenAI {
    constructor(opts) {
      this.opts = opts;
    }
    models = {
      generateContent: generateContentMock,
    };
  },
}));

describe("Saarthi AI with Gemini 4 Hydrogen & Maps Grounding", () => {
  const originalEnv = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_GEMINI_API_KEY: process.env.GOOGLE_GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GEMINI_API_KEY = "test-gemini-key";
    delete process.env.GOOGLE_GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GROQ_API_KEY;
  });

  afterEach(() => {
    if (originalEnv.GEMINI_API_KEY !== undefined) process.env.GEMINI_API_KEY = originalEnv.GEMINI_API_KEY;
    else delete process.env.GEMINI_API_KEY;
    if (originalEnv.GOOGLE_GEMINI_API_KEY !== undefined) process.env.GOOGLE_GEMINI_API_KEY = originalEnv.GOOGLE_GEMINI_API_KEY;
    else delete process.env.GOOGLE_GEMINI_API_KEY;
    if (originalEnv.GEMINI_MODEL !== undefined) process.env.GEMINI_MODEL = originalEnv.GEMINI_MODEL;
    else delete process.env.GEMINI_MODEL;
    if (originalEnv.GROQ_API_KEY !== undefined) process.env.GROQ_API_KEY = originalEnv.GROQ_API_KEY;
    else delete process.env.GROQ_API_KEY;
  });

  it("preserves deterministic symptom guidance without calling external AI", async () => {
    const { POST } = await import("../src/app/api/saarthi/route");
    const res = await POST(
      new Request("http://localhost/api/saarthi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "I have a fever and headache" }),
      }),
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.kind).toBe("care");
    expect(json.source).toBe("local-care-guidance");
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it("uses gemini-4-hydrogen with googleMaps tool and extracts clickable groundingLinks", async () => {
    generateContentMock.mockResolvedValueOnce({
      text: "Nearby hospitals include **AIIMS New Delhi** and **Safdarjung Hospital**. Call 108/112 in emergencies.",
      candidates: [
        {
          groundingMetadata: {
            groundingChunks: [
              {
                maps: {
                  title: "AIIMS New Delhi",
                  uri: "https://maps.google.com/?cid=111",
                  placeAnswerSources: {
                    reviewSnippets: [{ content: "24/7 emergency and trauma center" }],
                  },
                },
              },
              {
                maps: {
                  title: "Safdarjung Hospital",
                  uri: "https://maps.google.com/?cid=222",
                },
              },
            ],
          },
        },
      ],
    });

    const { POST } = await import("../src/app/api/saarthi/route");
    const res = await POST(
      new Request("http://localhost/api/saarthi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Find emergency hospitals nearby",
          location: { latitude: 28.6139, longitude: 77.209 },
        }),
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe("maps_grounded");
    expect(json.model).toBe("gemini-4-hydrogen");
    expect(json.source).toBe("live-gemini-maps-grounding");
    expect(json.groundingLinks).toHaveLength(2);
    expect(json.groundingLinks[0]).toEqual({
      title: "AIIMS New Delhi",
      uri: "https://maps.google.com/?cid=111",
      reviewSnippets: ["24/7 emergency and trauma center"],
    });

    expect(generateContentMock).toHaveBeenCalledTimes(1);
    const callArg = generateContentMock.mock.calls[0][0];
    expect(callArg.model).toBe("gemini-4-hydrogen");
    expect(callArg.config.tools).toEqual([{ googleMaps: {} }]);
    expect(callArg.config.responseMimeType).toBeUndefined();
    expect(callArg.config.responseSchema).toBeUndefined();
    expect(callArg.config.toolConfig).toEqual({
      retrievalConfig: {
        latLng: { latitude: 28.6139, longitude: 77.209 },
      },
    });
  });

  it("falls back to verified hospital directory with Google Maps search links when Maps Grounding hits 429 quota", async () => {
    generateContentMock
      .mockRejectedValueOnce(Object.assign(new Error("429 quota exceeded"), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error("429 quota exceeded"), { status: 429 }))
      .mockResolvedValueOnce({
        text: "- **AIIMS New Delhi** (New Delhi) — Call 108/112 in emergencies.",
      });

    const { POST } = await import("../src/app/api/saarthi/route");
    const res = await POST(
      new Request("http://localhost/api/saarthi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Find emergency hospitals near AIIMS New Delhi",
          mode: "maps_grounding",
        }),
      }),
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.kind).toBe("maps_grounded");
    expect(json.source).toBe("hospital-directory-maps-fallback");
    expect(Array.isArray(json.groundingLinks)).toBe(true);
    expect(json.groundingLinks.length).toBeGreaterThan(0);
    expect(json.groundingLinks[0].uri).toContain("https://www.google.com/maps/search/?api=1&query=");
    expect(json.groundingLinks[0].uri).toContain("utm_campaign=gmp_mcp_codeassist_v1_aistudio");
  });
});

