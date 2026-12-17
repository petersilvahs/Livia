import { Buffer } from "node:buffer";
import seedPersona from "../data/persona.json";

const KV_KEYS = {
  config: "studio:config",
  persona: "studio:persona",
  posts: "studio:posts",
};

function getDefaultConfig() {
  return {
    apiKey: "",
    textModel: "gemini-4-hydrogen",
    imageModel: "gemini-nano-banana-2.1",
    videoModel: "gemini-omni-1.2-flash",
    defaultAspect: "4:5",
    defaultVideoRatio: "9:16",
    defaultDuration: "10s",
    defaultResolution: "720p",
  };
}

function getDefaultPersona() {
  // Pre-seed Lívia's identity & Master Identity Prompt on first cloud boot.
  // referenceImages starts empty until photos are uploaded to R2 via the UI.
  return {
    ...seedPersona,
    referenceImages: [],
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getMimeExtension(mimeType = "") {
  const m = String(mimeType).toLowerCase();
  if (m.includes("png")) return ".png";
  if (m.includes("webp")) return ".webp";
  if (m.includes("mp4")) return ".mp4";
  return ".jpg";
}

function guessContentType(fileName = "") {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "image/jpeg";
}

async function readKvJson(env, key, fallbackFn) {
  const raw = await env.STUDIO_KV.get(key);
  if (!raw) return fallbackFn();
  try {
    return JSON.parse(raw);
  } catch {
    return fallbackFn();
  }
}

async function writeKvJson(env, key, value) {
  await env.STUDIO_KV.put(key, JSON.stringify(value));
}

async function getEffectiveApiKey(env) {
  const cfg = await readKvJson(env, KV_KEYS.config, getDefaultConfig);
  if (cfg.apiKey && String(cfg.apiKey).trim()) {
    return String(cfg.apiKey).trim();
  }
  if (env.GEMINI_API_KEY && String(env.GEMINI_API_KEY).trim()) {
    return String(env.GEMINI_API_KEY).trim();
  }
  return "";
}

async function timingSafePasswordMatch(provided, expected) {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function checkBasicAuth(request, env) {
  const expectedPassword = env.DASHBOARD_PASSWORD;
  if (!expectedPassword || !String(expectedPassword).trim()) {
    return null; // No password configured
  }

  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.startsWith("Basic ")) {
    try {
      const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf-8");
      const sep = decoded.indexOf(":");
      const providedPassword = sep >= 0 ? decoded.slice(sep + 1) : decoded;
      if (await timingSafePasswordMatch(providedPassword, String(expectedPassword).trim())) {
        return null; // Authorized
      }
    } catch {
      // Fall through to 401
    }
  }

  return new Response("Autenticacao necessaria", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Basic realm="Livia Influencer Studio", charset="UTF-8"',
      "Cache-Control": "no-store",
    },
  });
}

async function invokeGeminiInteraction(body, apiKey) {
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY nao configurada. Configure o secret GEMINI_API_KEY na Cloudflare ou clique em 'Configurar Gemini API' no painel."
    );
  }

  const resp = await fetch("https://generativelanguage.googleapis.com/v1/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      "Api-Revision": "2026-05-20",
    },
    body: JSON.stringify(body),
  });

  const respText = await resp.text();
  if (!resp.ok) {
    throw new Error(`Gemini API erro (${resp.status}): ${respText}`);
  }
  return JSON.parse(respText);
}

function extractModelContent(interaction, contentType) {
  const results = [];
  if (!interaction || !Array.isArray(interaction.steps)) return results;
  for (const step of interaction.steps) {
    if (step?.type === "model_output" && Array.isArray(step.content)) {
      for (const part of step.content) {
        if (part?.type === contentType) {
          results.push(part);
        }
      }
    }
  }
  return results;
}

async function readJsonBody(request) {
  const text = await request.text();
  if (!text.trim()) return {};
  return JSON.parse(text);
}

async function handleApi(request, url, env) {
  const method = request.method;
  const path = url.pathname;

  if (method === "GET" && path === "/api/state") {
    const [cfg, persona, postsDb, apiKey] = await Promise.all([
      readKvJson(env, KV_KEYS.config, getDefaultConfig),
      readKvJson(env, KV_KEYS.persona, getDefaultPersona),
      readKvJson(env, KV_KEYS.posts, () => ({ items: [] })),
      getEffectiveApiKey(env),
    ]);

    const safeCfg = {
      ...cfg,
      apiKey: apiKey ? "••••••••" + apiKey.slice(-4) : "",
    };

    return jsonResponse({
      hasApiKey: Boolean(apiKey),
      config: safeCfg,
      persona,
      posts: Array.isArray(postsDb.items) ? postsDb.items : [],
    });
  }

  if (method === "POST" && path === "/api/config") {
    const body = await readJsonBody(request);
    const cfg = await readKvJson(env, KV_KEYS.config, getDefaultConfig);

    if (typeof body.apiKey === "string" && body.apiKey.trim() && !body.apiKey.startsWith("••••")) {
      cfg.apiKey = body.apiKey.trim();
    }

    const allowedKeys = [
      "textModel",
      "imageModel",
      "videoModel",
      "defaultAspect",
      "defaultVideoRatio",
      "defaultDuration",
      "defaultResolution",
    ];
    for (const k of allowedKeys) {
      if (body[k]) cfg[k] = body[k];
    }

    await writeKvJson(env, KV_KEYS.config, cfg);
    const effective = await getEffectiveApiKey(env);
    return jsonResponse({ ok: true, hasApiKey: Boolean(effective) });
  }

  if (method === "POST" && path === "/api/test-connection") {
    const [apiKey, cfg] = await Promise.all([
      getEffectiveApiKey(env),
      readKvJson(env, KV_KEYS.config, getDefaultConfig),
    ]);
    const res = await invokeGeminiInteraction(
      { model: cfg.textModel || "gemini-3.5-flash-lite", input: "Responda apenas: OK", store: false },
      apiKey
    );
    const texts = extractModelContent(res, "text");
    const reply = texts.length > 0 ? texts[0].text : "Conectado";
    return jsonResponse({ ok: true, message: `Conexao OK! (${reply})` });
  }

  if (method === "POST" && path === "/api/persona") {
    const body = await readJsonBody(request);
    const current = await readKvJson(env, KV_KEYS.persona, getDefaultPersona);
    const updated = { ...current, ...body };
    await writeKvJson(env, KV_KEYS.persona, updated);
    return jsonResponse({ ok: true, persona: updated });
  }

  if (method === "POST" && path === "/api/persona/refs") {
    const body = await readJsonBody(request);
    let b64 = body.data || "";
    let mime = body.mimeType || "image/jpeg";
    const label = body.label || "Referencia";

    if (!String(b64).trim()) {
      return jsonResponse({ error: "Imagem vazia" }, 400);
    }

    const dataUrlMatch = String(b64).match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      mime = dataUrlMatch[1];
      b64 = dataUrlMatch[2];
    }

    const refId = `ref_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const ext = getMimeExtension(mime);
    const fileName = `${refId}${ext}`;
    const bytes = Buffer.from(b64, "base64");

    await env.STUDIO_KV.put(`media:refs/${fileName}`, bytes, {
      metadata: { contentType: mime },
    });

    const persona = await readKvJson(env, KV_KEYS.persona, getDefaultPersona);
    const refs = Array.isArray(persona.referenceImages) ? [...persona.referenceImages] : [];
    const newRef = {
      id: refId,
      label,
      fileName,
      mimeType: mime,
      url: `/media/refs/${fileName}`,
    };
    refs.push(newRef);
    persona.referenceImages = refs;
    await writeKvJson(env, KV_KEYS.persona, persona);

    return jsonResponse({ ok: true, ref: newRef, referenceImages: refs });
  }

  const refDelMatch = path.match(/^\/api\/persona\/refs\/([^/]+)$/);
  if (method === "DELETE" && refDelMatch) {
    const refId = decodeURIComponent(refDelMatch[1]);
    const persona = await readKvJson(env, KV_KEYS.persona, getDefaultPersona);
    const kept = [];

    for (const r of persona.referenceImages || []) {
      if (r.id === refId) {
        if (r.fileName) {
          await env.STUDIO_KV.delete(`media:refs/${r.fileName}`);
        }
      } else {
        kept.push(r);
      }
    }

    persona.referenceImages = kept;
    await writeKvJson(env, KV_KEYS.persona, persona);
    return jsonResponse({ ok: true, referenceImages: kept });
  }

  if (method === "POST" && path === "/api/posts/generate-batch") {
    const body = await readJsonBody(request);
    const [apiKey, cfg, persona] = await Promise.all([
      getEffectiveApiKey(env),
      readKvJson(env, KV_KEYS.config, getDefaultConfig),
      readKvJson(env, KV_KEYS.persona, getDefaultPersona),
    ]);

    const count = Number(body.count) || 5;
    const campaign = body.campaign || "Rotina semanal variada com foco em crescimento organico";
    const includeTalk = Boolean(body.includeSpeaking);
    const formats = Array.isArray(body.formats) && body.formats.length > 0
      ? body.formats.join(", ")
      : "Reels com Fala, Reels Lifestyle, Foto Feed 4:5";

    const pillarsStr = (persona.pillars || []).join(", ");
    const platformsStr = (persona.platforms || []).join(", ");
    const masterPrompt = (persona.masterIdentityPrompt || "").trim();
    const masterBlock = masterPrompt
      ? `\nMASTER IDENTITY PROMPT (OBRIGATORIO RESPEITAR 100%):\n${masterPrompt}\n`
      : "";

    const sysPrompt = `Voce e um Diretor Criativo e Estrategista de Redes Sociais especialista em AI Influencers de altissima qualidade visual e engajamento organico (Instagram, TikTok e YouTube Shorts).

BIBLIA DA PERSONAGEM:
- Nome: ${persona.name || ""} (${persona.handle || ""})
- Nicho: ${persona.niche || ""}
- Bio/Personalidade: ${persona.bio || ""}
- Aparencia fisica: ${persona.appearance || ""}
- Estilo fotografico padrao: ${persona.visualStyle || ""}
- Estilo de voz/fala: ${persona.voiceStyle || ""}
- Pilares: ${pillarsStr}
- Plataformas: ${platformsStr}
- Regras do que evitar: ${persona.avoidRules || ""}
${masterBlock}
REGRAS DE QUALIDADE:
1. O campo 'imagePrompt' DEVE ser escrito em INGLES especificando claramente as variaveis de cena (LOCATION, ACTIVITY, CLOTHING, POSE, EXPRESSION, CAMERA, LIGHTING), respeitando o realismo fotografico e identidade definidos na Biblia/Master Identity Prompt, sem contradizer tracos fixos, tatuagens ou acessorios da personagem.
2. O campo 'videoPrompt' DEVE ser escrito em INGLES cinematografico natural descrevendo movimento suave de camera, expressoes naturais, gestos e ambiente, partindo da imagem aprovada como primeiro frame. Se houver fala ('spokenScript'), instrua o modelo de video a sincronizar a fala natural em portugues do Brasil com expressoes autenticas.
3. Legendas ('instagramCaption' e 'shortCaption') e 'spokenScript' devem ser em PORTUGUES DO BRASIL natural, envolvente, com gancho forte nos primeiros segundos e CTA.`;

    const talkRule = includeTalk
      ? "SIM, priorize falas curtas e naturais de 6 a 12 segundos"
      : "Opcional, foco principal em cenas visuais/lifestyle";

    const userPrompt = `Gere exatamente ${count} pautas de conteudo otimizadas para a campanha/tema: "${campaign}".
Formatos desejados: ${formats}.
Incluir roteiros de fala (para videos falados): ${talkRule}.
Retorne um JSON valido seguindo exatamente o schema fornecido.`;

    const schema = {
      type: "object",
      properties: {
        posts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Titulo curto e chamativo da pauta" },
              format: {
                type: "string",
                enum: ["Reels com Fala", "Reels Lifestyle", "Foto Feed 4:5", "Carrossel", "Stories"],
              },
              pillar: { type: "string", description: "Pilar de conteudo" },
              hook: { type: "string", description: "Gancho dos primeiros 2 segundos ou frase de impacto" },
              aspectRatio: { type: "string", enum: ["4:5", "9:16", "1:1"] },
              imagePrompt: { type: "string", description: "Prompt detalhado em ingles para gerar a foto base com consistencia da personagem" },
              videoPrompt: { type: "string", description: "Prompt cinematografico em ingles para animar a foto em video" },
              spokenScript: { type: "string", description: "Fala curta em PT-BR para o video (ou vazio se for apenas visual)" },
              instagramCaption: { type: "string", description: "Legenda completa para Instagram com CTA" },
              shortCaption: { type: "string", description: "Legenda curta para TikTok e YouTube Shorts" },
              hashtags: { type: "string", description: "5 a 8 hashtags relevantes" },
            },
            required: [
              "title", "format", "pillar", "hook", "aspectRatio",
              "imagePrompt", "videoPrompt", "spokenScript",
              "instagramCaption", "shortCaption", "hashtags",
            ],
          },
        },
      },
      required: ["posts"],
    };

    const res = await invokeGeminiInteraction(
      {
        model: cfg.textModel || "gemini-4-hydrogen",
        system_instruction: sysPrompt,
        input: userPrompt,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema,
        },
        store: false,
      },
      apiKey
    );

    const texts = extractModelContent(res, "text");
    if (texts.length === 0) {
      throw new Error("O modelo nao retornou texto estruturado.");
    }
    const parsed = JSON.parse(texts[0].text);

    const postsDb = await readKvJson(env, KV_KEYS.posts, () => ({ items: [] }));
    const existing = Array.isArray(postsDb.items) ? postsDb.items : [];
    const created = (parsed.posts || []).map((p) => ({
      id: `post_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      status: "pauta",
      title: p.title || "",
      format: p.format || "Reels com Fala",
      pillar: p.pillar || "",
      hook: p.hook || "",
      aspectRatio: p.aspectRatio || "9:16",
      imagePrompt: p.imagePrompt || "",
      videoPrompt: p.videoPrompt || "",
      spokenScript: p.spokenScript || "",
      instagramCaption: p.instagramCaption || "",
      shortCaption: p.shortCaption || "",
      hashtags: p.hashtags || "",
      images: [],
      approvedImageId: "",
      videos: [],
    }));

    postsDb.items = [...created, ...existing];
    await writeKvJson(env, KV_KEYS.posts, postsDb);
    return jsonResponse({ ok: true, created, posts: postsDb.items });
  }

  if (method === "POST" && path === "/api/posts/import-batch") {
    const body = await readJsonBody(request);
    const rawList = Array.isArray(body) ? body : (Array.isArray(body.posts) ? body.posts : []);
    if (rawList.length === 0) {
      return jsonResponse({ error: "Nenhuma pauta encontrada no JSON. Envie um array ou { \"posts\": [...] }." }, 400);
    }

    const postsDb = await readKvJson(env, KV_KEYS.posts, () => ({ items: [] }));
    const existing = Array.isArray(postsDb.items) ? postsDb.items : [];
    const created = rawList.map((p) => ({
      id: `post_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
      createdAt: new Date().toISOString(),
      status: "pauta",
      title: p.title || "Nova Pauta Importada",
      format: p.format || "Reels com Fala",
      pillar: p.pillar || "Lifestyle",
      hook: p.hook || "",
      aspectRatio: p.aspectRatio || "9:16",
      imagePrompt: p.imagePrompt || "",
      videoPrompt: p.videoPrompt || "",
      spokenScript: p.spokenScript || "",
      instagramCaption: p.instagramCaption || "",
      shortCaption: p.shortCaption || "",
      hashtags: p.hashtags || "",
      images: [],
      approvedImageId: "",
      videos: [],
    }));

    postsDb.items = [...created, ...existing];
    await writeKvJson(env, KV_KEYS.posts, postsDb);
    return jsonResponse({ ok: true, created, posts: postsDb.items });
  }

  const uploadMediaMatch = path.match(/^\/api\/posts\/([^/]+)\/upload-media$/);
  if (method === "POST" && uploadMediaMatch) {
    const postId = decodeURIComponent(uploadMediaMatch[1]);
    const body = await readJsonBody(request);
    const kind = body.kind === "video" ? "video" : "image";
    let b64 = body.data || "";
    let mime = body.mimeType || (kind === "video" ? "video/mp4" : "image/jpeg");

    if (!String(b64).trim()) {
      return jsonResponse({ error: "Arquivo vazio" }, 400);
    }

    const dataUrlMatch = String(b64).match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      mime = dataUrlMatch[1];
      b64 = dataUrlMatch[2];
    }

    const postsDb = await readKvJson(env, KV_KEYS.posts, () => ({ items: [] }));
    const items = Array.isArray(postsDb.items) ? [...postsDb.items] : [];
    const targetIdx = items.findIndex((it) => it.id === postId);
    if (targetIdx < 0) return jsonResponse({ error: "Post nao encontrado" }, 404);

    const post = { ...items[targetIdx] };
    const ext = kind === "video" ? ".mp4" : getMimeExtension(mime);
    const prefix = kind === "video" ? "vid" : "img";
    const folder = kind === "video" ? "videos" : "images";
    const mediaId = `${prefix}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const fileName = `${mediaId}${ext}`;
    const bytes = Buffer.from(b64, "base64");

    await env.STUDIO_KV.put(`media:${folder}/${fileName}`, bytes, {
      metadata: { contentType: mime },
    });

    const newMedia = {
      id: mediaId,
      fileName,
      mimeType: mime,
      url: `/media/${folder}/${fileName}`,
      model: "upload-manual",
      aspectRatio: post.aspectRatio || (kind === "video" ? "9:16" : "4:5"),
      ...(kind === "video" ? { duration: "manual", resolution: "upload" } : {}),
      createdAt: new Date().toISOString(),
    };

    if (kind === "video") {
      post.videos = [...(post.videos || []), newMedia];
      post.status = "video";
    } else {
      post.images = [...(post.images || []), newMedia];
      if (!post.approvedImageId) post.approvedImageId = mediaId;
      if (post.status === "pauta") post.status = "imagem";
    }

    items[targetIdx] = post;
    postsDb.items = items;
    await writeKvJson(env, KV_KEYS.posts, postsDb);
    return jsonResponse({ ok: true, media: newMedia, post });
  }

  if (method === "POST" && path === "/api/posts") {
    const body = await readJsonBody(request);
    const postsDb = await readKvJson(env, KV_KEYS.posts, () => ({ items: [] }));
    const items = Array.isArray(postsDb.items) ? [...postsDb.items] : [];

    if (body.id) {
      const idx = items.findIndex((it) => it.id === body.id);
      if (idx < 0) return jsonResponse({ error: "Post nao encontrado" }, 404);
      items[idx] = { ...items[idx], ...body };
    } else {
      const newPost = {
        id: `post_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
        createdAt: new Date().toISOString(),
        status: body.status || "pauta",
        title: body.title || "Nova Pauta",
        format: body.format || "Reels com Fala",
        pillar: body.pillar || "Lifestyle",
        hook: body.hook || "",
        aspectRatio: body.aspectRatio || "9:16",
        imagePrompt: body.imagePrompt || "",
        videoPrompt: body.videoPrompt || "",
        spokenScript: body.spokenScript || "",
        instagramCaption: body.instagramCaption || "",
        shortCaption: body.shortCaption || "",
        hashtags: body.hashtags || "",
        images: [],
        approvedImageId: "",
        videos: [],
      };
      items.unshift(newPost);
    }

    postsDb.items = items;
    await writeKvJson(env, KV_KEYS.posts, postsDb);
    return jsonResponse({ ok: true, posts: items });
  }

  const postDelMatch = path.match(/^\/api\/posts\/([^/]+)$/);
  if (method === "DELETE" && postDelMatch) {
    const postId = decodeURIComponent(postDelMatch[1]);
    const postsDb = await readKvJson(env, KV_KEYS.posts, () => ({ items: [] }));
    const kept = (postsDb.items || []).filter((it) => it.id !== postId);
    postsDb.items = kept;
    await writeKvJson(env, KV_KEYS.posts, postsDb);
    return jsonResponse({ ok: true, posts: kept });
  }

  const genImgMatch = path.match(/^\/api\/posts\/([^/]+)\/generate-image$/);
  if (method === "POST" && genImgMatch) {
    const postId = decodeURIComponent(genImgMatch[1]);
    const body = await readJsonBody(request);
    const [apiKey, cfg, persona, postsDb] = await Promise.all([
      getEffectiveApiKey(env),
      readKvJson(env, KV_KEYS.config, getDefaultConfig),
      readKvJson(env, KV_KEYS.persona, getDefaultPersona),
      readKvJson(env, KV_KEYS.posts, () => ({ items: [] })),
    ]);

    const items = Array.isArray(postsDb.items) ? [...postsDb.items] : [];
    const targetIdx = items.findIndex((it) => it.id === postId);
    if (targetIdx < 0) return jsonResponse({ error: "Post nao encontrado" }, 404);

    const post = { ...items[targetIdx] };
    const model = body.model || cfg.imageModel || "gemini-nano-banana-2.1";
    const aspectRatio = body.aspectRatio || post.aspectRatio || cfg.defaultAspect || "4:5";
    const imageSize = String(body.imageSize || "1K").toUpperCase();
    const promptText = body.prompt || post.imagePrompt || "";

    const inputParts = [];
    const refs = Array.isArray(persona.referenceImages) ? persona.referenceImages.slice(0, 6) : [];
    for (const ref of refs) {
      const arrBuf = await env.STUDIO_KV.get(`media:refs/${ref.fileName}`, { type: "arrayBuffer" });
      if (arrBuf) {
        const b64 = Buffer.from(arrBuf).toString("base64");
        inputParts.push({
          type: "image",
          data: b64,
          mime_type: ref.mimeType || "image/jpeg",
        });
      }
    }

    const masterPrompt = (persona.masterIdentityPrompt || "").trim();
    let fullPrompt;
    if (masterPrompt) {
      fullPrompt = `${masterPrompt}\n\n---\nSCENE SPECIFICATION FOR THIS GENERATION:\n${promptText}`;
    } else {
      const identityPrefix = inputParts.length > 0
        ? "Use the exact person shown in the reference images above, preserving her exact face, facial features, hair, skin tone, and identity with 100% consistency. "
        : `Subject appearance: ${persona.appearance || ""}. `;
      fullPrompt = `${identityPrefix}${promptText}\nPhotography style: ${persona.visualStyle || ""}\nAvoid: ${persona.avoidRules || ""}`;
    }

    inputParts.push({ type: "text", text: fullPrompt });

    const res = await invokeGeminiInteraction(
      {
        model,
        input: inputParts,
        response_format: {
          type: "image",
          aspect_ratio: aspectRatio,
          image_size: imageSize,
        },
        store: false,
      },
      apiKey
    );

    const imgParts = extractModelContent(res, "image");
    if (imgParts.length === 0) {
      throw new Error("Nenhuma imagem foi retornada pela API. Tente ajustar o prompt.");
    }

    const imgPart = imgParts[0];
    const mime = imgPart.mime_type || "image/png";
    const ext = getMimeExtension(mime);
    const imgId = `img_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const fileName = `${imgId}${ext}`;
    const bytes = Buffer.from(imgPart.data, "base64");

    await env.STUDIO_KV.put(`media:images/${fileName}`, bytes, {
      metadata: { contentType: mime },
    });

    const newImg = {
      id: imgId,
      fileName,
      mimeType: mime,
      url: `/media/images/${fileName}`,
      model,
      aspectRatio,
      createdAt: new Date().toISOString(),
    };

    post.images = [...(post.images || []), newImg];
    if (!post.approvedImageId) post.approvedImageId = imgId;
    if (post.status === "pauta") post.status = "imagem";

    items[targetIdx] = post;
    postsDb.items = items;
    await writeKvJson(env, KV_KEYS.posts, postsDb);

    return jsonResponse({ ok: true, image: newImg, post });
  }

  const genVidMatch = path.match(/^\/api\/posts\/([^/]+)\/generate-video$/);
  if (method === "POST" && genVidMatch) {
    const postId = decodeURIComponent(genVidMatch[1]);
    const body = await readJsonBody(request);
    const [apiKey, cfg, persona, postsDb] = await Promise.all([
      getEffectiveApiKey(env),
      readKvJson(env, KV_KEYS.config, getDefaultConfig),
      readKvJson(env, KV_KEYS.persona, getDefaultPersona),
      readKvJson(env, KV_KEYS.posts, () => ({ items: [] })),
    ]);

    const items = Array.isArray(postsDb.items) ? [...postsDb.items] : [];
    const targetIdx = items.findIndex((it) => it.id === postId);
    if (targetIdx < 0) return jsonResponse({ error: "Post nao encontrado" }, 404);

    const post = { ...items[targetIdx] };
    const model = body.model || cfg.videoModel || "gemini-omni-1.2-flash";
    const aspectRatio = body.aspectRatio || cfg.defaultVideoRatio || "9:16";
    const duration = body.duration || cfg.defaultDuration || "10s";
    const resolution = body.resolution || cfg.defaultResolution || "720p";
    const videoPrompt = body.videoPrompt || post.videoPrompt || "";
    const spoken = "spokenScript" in body ? body.spokenScript : (post.spokenScript || "");
    const imageId = body.imageId || post.approvedImageId;

    const inputParts = [];
    const postImgs = Array.isArray(post.images) ? post.images : [];
    const firstFrame = postImgs.find((im) => im.id === imageId) || postImgs[0];

    if (firstFrame) {
      const arrBuf = await env.STUDIO_KV.get(`media:images/${firstFrame.fileName}`, { type: "arrayBuffer" });
      if (arrBuf) {
        const b64 = Buffer.from(arrBuf).toString("base64");
        inputParts.push({
          type: "image",
          data: b64,
          mime_type: firstFrame.mimeType || "image/jpeg",
        });
      }
    }

    const dialogueBlock = spoken && String(spoken).trim()
      ? `\nSpoken dialogue (Brazilian Portuguese, natural lip-sync, voice style: ${persona.voiceStyle || ""}): "${String(spoken).trim()}"`
      : "";

    const fullVideoPrompt = `Animate smoothly starting from the provided first frame, keeping the woman's exact face, outfit, lighting, and environment consistent. ${videoPrompt}${dialogueBlock}`;
    inputParts.push({ type: "text", text: fullVideoPrompt });

    const res = await invokeGeminiInteraction(
      {
        model,
        input: inputParts,
        response_format: {
          type: "video",
          aspect_ratio: aspectRatio,
          duration,
          resolution,
        },
        store: false,
      },
      apiKey
    );

    const vidParts = extractModelContent(res, "video");
    if (vidParts.length === 0) {
      throw new Error(
        "Nenhum video foi retornado pela API. Verifique se o modelo gemini-omni-1.2-flash esta habilitado na sua conta."
      );
    }

    const vidPart = vidParts[0];
    const vidId = `vid_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const fileName = `${vidId}.mp4`;
    const bytes = Buffer.from(vidPart.data, "base64");

    await env.STUDIO_KV.put(`media:videos/${fileName}`, bytes, {
      metadata: { contentType: "video/mp4" },
    });

    const newVid = {
      id: vidId,
      fileName,
      mimeType: "video/mp4",
      url: `/media/videos/${fileName}`,
      model,
      aspectRatio,
      duration,
      resolution,
      createdAt: new Date().toISOString(),
    };

    post.videos = [...(post.videos || []), newVid];
    post.status = "video";

    items[targetIdx] = post;
    postsDb.items = items;
    await writeKvJson(env, KV_KEYS.posts, postsDb);

    return jsonResponse({ ok: true, video: newVid, post });
  }

  return jsonResponse({ error: "Rota nao encontrada" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      const authError = await checkBasicAuth(request, env);
      if (authError) return authError;

      // Stream media directly from Workers KV (free tier, no R2/credit card required)
      const mediaMatch = path.match(/^\/media\/(refs|images|videos)\/([^/]+)$/);
      if (request.method === "GET" && mediaMatch) {
        const folder = mediaMatch[1];
        const fileName = decodeURIComponent(mediaMatch[2]);
        const key = `media:${folder}/${fileName}`;
        const { value, metadata } = await env.STUDIO_KV.getWithMetadata(key, { type: "stream" });
        if (!value) {
          return jsonResponse({ error: "Arquivo nao encontrado" }, 404);
        }
        const headers = new Headers();
        headers.set("Content-Type", metadata?.contentType || guessContentType(fileName));
        headers.set("Cache-Control", "public, max-age=31536000, immutable");
        return new Response(value, { status: 200, headers });
      }

      if (path.startsWith("/api/")) {
        console.log(JSON.stringify({ message: "api_request", method: request.method, path }));
        return await handleApi(request, url, env);
      }

      // Serve static frontend assets from ./public
      return await env.ASSETS.fetch(request);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ message: "unhandled_error", method: request.method, path, error: message }));
      return jsonResponse({ error: message }, 500);
    }
  },
};
