import { NextResponse } from "next/server";
import { getKindeServerSession } from "@kinde-oss/kinde-auth-nextjs/server";
import { YoutubeTranscript } from "youtube-transcript";

// Replaces the old external FastAPI backend: turns a YouTube video into an
// SEO-optimized article with Google Gemini.
//
// 1. Fast path: fetch the transcript ourselves and send the text to Gemini.
// 2. Fallback: YouTube often blocks transcript requests from cloud servers
//    (Vercel, Render, ...). Then Gemini is given the YouTube URL and reads the
//    video itself, so it works wherever the app is hosted.

export const dynamic = "force-dynamic";
// Vercel Hobby allows up to 60s per request; the video fallback needs most of it.
export const maxDuration = 60;

// Flash-Lite is Gemini's lowest-latency model (~4-5s per article in testing).
// The "-latest" alias always points to Google's newest Lite release, so it won't
// be retired out from under the app. Override with GEMINI_MODEL in .env.
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
// Tried in order when a model is overloaded (503), rate-limited (429), gone (404) or slow.
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const PER_MODEL_TIMEOUT_MS = 20_000;
// Reading a video directly takes longer than reading a transcript.
const VIDEO_TIMEOUT_MS = 45_000;
const TRANSCRIPT_TIMEOUT_MS = 8_000;
// Stay under maxDuration so the user gets an error message instead of a platform timeout.
const TOTAL_BUDGET_MS = 55_000;

const INSTRUCTIONS =
    "Turn this into an SEO-optimized, well-structured article. Write it in English using English characters. " +
    "Use plain text with clear headings; do not use Markdown symbols. " +
    "Output only the article itself, with no introduction or closing remarks.";

type Part = { text: string } | { file_data: { file_uri: string } };
const MAX_TRANSCRIPT_CHARS = 100_000;

function decodeEntities(text: string) {
    return text
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    return Promise.race([
        promise,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
    ]);
}

async function getTranscript(videoId: string) {
    let segments;
    try {
        segments = await withTimeout(YoutubeTranscript.fetchTranscript(videoId, { lang: "en" }), TRANSCRIPT_TIMEOUT_MS);
    } catch {
        // No English track: fall back to whatever language the video has.
        segments = await withTimeout(YoutubeTranscript.fetchTranscript(videoId), TRANSCRIPT_TIMEOUT_MS);
    }
    const text = decodeEntities(segments.map((s) => s.text).join(" ")).trim();
    if (!text) throw new Error("empty transcript");
    return text.slice(0, MAX_TRANSCRIPT_CHARS);
}

async function generateArticle(parts: Part[], timeoutMs: number, deadline: number) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

    const models = Array.from(new Set([GEMINI_MODEL, ...FALLBACK_MODELS]));
    let lastError = "";
    for (const model of models) {
        const remaining = deadline - Date.now();
        if (remaining < 3_000) break;
        let res: Response;
        try {
            res = await callGemini(apiKey, model, parts, Math.min(timeoutMs, remaining));
        } catch (err) {
            lastError = `${model} timed out or failed: ${err}`;
            continue;
        }
        if (res.ok) {
            const data = await res.json();
            const text: string | undefined = data?.candidates?.[0]?.content?.parts
                ?.map((p: { text?: string }) => p.text ?? "")
                .join("");
            if (text) return text.trim();
            lastError = `${model} returned no text`;
            continue;
        }
        lastError = `${model} failed (${res.status}): ${(await res.text()).slice(0, 300)}`;
        if (res.status !== 503 && res.status !== 429 && res.status !== 404) break;
    }
    throw new Error(lastError);
}

function callGemini(apiKey: string, model: string, parts: Part[], timeoutMs: number) {
    return fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify({
                contents: [{ role: "user", parts }],
                generationConfig: {
                    temperature: 0.9,
                    maxOutputTokens: 8192,
                    // Fewer tokens per video frame: faster, and the article only needs the audio.
                    mediaResolution: "MEDIA_RESOLUTION_LOW",
                },
            }),
        },
    );
}

export async function GET(req: Request) {
    const { getUser } = getKindeServerSession();
    const user = await getUser();
    if (!user) {
        return NextResponse.json({ error: "Not authorized" }, { status: 401 });
    }

    const videoId = new URL(req.url).searchParams.get("id") ?? "";
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        return NextResponse.json({ error: "Invalid YouTube video ID" }, { status: 400 });
    }

    const deadline = Date.now() + TOTAL_BUDGET_MS;

    // 1. Fast path: our own transcript.
    let transcript: string | null = null;
    try {
        transcript = await getTranscript(videoId);
    } catch (err) {
        console.warn("Transcript unavailable, letting Gemini read the video instead:", err);
    }

    try {
        const text = transcript
            ? await generateArticle([{ text: `Video transcript:\n${transcript}\n\n${INSTRUCTIONS}` }], PER_MODEL_TIMEOUT_MS, deadline)
            // 2. Fallback: Gemini fetches and watches the YouTube video itself.
            : await generateArticle([
                { file_data: { file_uri: `https://www.youtube.com/watch?v=${videoId}` } },
                { text: `Base the article on what is said in this video. ${INSTRUCTIONS}` },
            ], VIDEO_TIMEOUT_MS, deadline);
        return NextResponse.json({ text });
    } catch (err) {
        console.error("Article generation error:", err);
        return NextResponse.json(
            { error: "Couldn't generate an article for this video. It may be private, age-restricted or too long. Please try a different video." },
            { status: 502 },
        );
    }
}
