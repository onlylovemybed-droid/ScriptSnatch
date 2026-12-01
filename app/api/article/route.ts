import { NextResponse } from "next/server";
import { getKindeServerSession } from "@kinde-oss/kinde-auth-nextjs/server";
import { YoutubeTranscript } from "youtube-transcript";

// Replaces the old external FastAPI backend: fetches a YouTube transcript and
// asks Google Gemini to turn it into an SEO-optimized article.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Flash-Lite is Gemini's lowest-latency model (~4-5s per article in testing).
// The "-latest" alias always points to Google's newest Lite release, so it won't
// be retired out from under the app. Override with GEMINI_MODEL in .env.
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
// Tried in order when a model is overloaded (503), rate-limited (429), gone (404) or slow.
const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const PER_MODEL_TIMEOUT_MS = 20_000;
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

async function getTranscript(videoId: string) {
    let segments;
    try {
        segments = await YoutubeTranscript.fetchTranscript(videoId, { lang: "en" });
    } catch {
        // No English track: fall back to whatever language the video has.
        segments = await YoutubeTranscript.fetchTranscript(videoId);
    }
    return decodeEntities(segments.map((s) => s.text).join(" ")).slice(0, MAX_TRANSCRIPT_CHARS);
}

async function generateArticle(transcript: string) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

    const models = Array.from(new Set([GEMINI_MODEL, ...FALLBACK_MODELS]));
    let lastError = "";
    for (const model of models) {
        let res: Response;
        try {
            res = await callGemini(apiKey, model, transcript);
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

function callGemini(apiKey: string, model: string, transcript: string) {
    return fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            signal: AbortSignal.timeout(PER_MODEL_TIMEOUT_MS),
            body: JSON.stringify({
                contents: [{
                    role: "user",
                    parts: [{
                        text: `${transcript}\n\nTurn this video transcript into an SEO-optimized, well-structured article. ` +
                            `Write it in English using English characters. Use plain text with clear headings; do not use Markdown symbols.`,
                    }],
                }],
                generationConfig: { temperature: 0.9, maxOutputTokens: 8192 },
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

    let transcript: string;
    try {
        transcript = await getTranscript(videoId);
    } catch (err) {
        console.error("Transcript error:", err);
        return NextResponse.json({ error: "Transcript not available for this video" }, { status: 422 });
    }

    try {
        const text = await generateArticle(transcript);
        return NextResponse.json({ text });
    } catch (err) {
        console.error("Article generation error:", err);
        return NextResponse.json({ error: "Article generation failed" }, { status: 502 });
    }
}
