const state = {
  hasApiKey: false,
  config: {},
  persona: {},
  posts: [],
  filter: "all",
  activePostId: null,
};

const $ = (id) => document.getElementById(id);

function showToast(message, type = "info") {
  const container = $("toastContainer");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data;
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function statusLabel(status) {
  switch (status) {
    case "pauta": return "📝 Pauta";
    case "imagem": return "🖼️ Com Imagem";
    case "video": return "🎥 Com Vídeo";
    case "pronto": return "🚀 Pronto";
    default: return status || "📝 Pauta";
  }
}

/* ==================== LOAD & RENDER ==================== */

async function loadState() {
  try {
    const data = await api("/api/state");
    state.hasApiKey = Boolean(data.hasApiKey);
    state.config = data.config || {};
    state.persona = data.persona || {};
    state.posts = Array.isArray(data.posts) ? data.posts : [];
    renderAll();
  } catch (err) {
    showToast(`Erro ao carregar dados: ${err.message}`, "error");
  }
}

function renderAll() {
  renderApiStatus();
  renderPersona();
  renderStatsAndPosts();
  if (state.activePostId) {
    const active = state.posts.find((p) => p.id === state.activePostId);
    if (active) renderPostModal(active);
  }
}

function renderApiStatus() {
  const pill = $("apiStatusPill");
  const text = $("apiStatusText");
  if (state.hasApiKey) {
    pill.classList.add("connected");
    text.textContent = "Gemini API conectada";
  } else {
    pill.classList.remove("connected");
    text.textContent = "API não configurada";
  }
  $("cfgApiKey").value = state.config.apiKey || "";
  if (state.config.textModel) {
    $("cfgTextModel").value = state.config.textModel;
  }
  if (state.config.imageModel) {
    $("cfgImageModel").value = state.config.imageModel;
    $("imgModelSelect").value = state.config.imageModel;
  }
  if (state.config.videoModel) {
    $("cfgVideoModel").value = state.config.videoModel;
  }
}

function renderPersona() {
  const p = state.persona || {};
  const refs = Array.isArray(p.referenceImages) ? p.referenceImages : [];

  $("sidebarPersonaName").textContent = p.name || "Nova Persona IA";
  $("sidebarPersonaHandle").textContent = p.handle || "@suapersona.ia";
  $("navRefCount").textContent = `${refs.length} ref${refs.length === 1 ? "" : "s"}`;
  $("modalRefNotice").textContent = `${Math.min(refs.length, 6)} foto(s) de ref. ativas`;

  const avatar = $("sidebarAvatar");
  if (refs.length > 0) {
    avatar.innerHTML = `<img src="${refs[0].url}" alt="Avatar" />`;
  } else {
    const initials = (p.name || "IA").slice(0, 2).toUpperCase();
    avatar.textContent = initials;
  }

  $("pName").value = p.name || "";
  $("pHandle").value = p.handle || "";
  $("pNiche").value = p.niche || "";
  $("pBio").value = p.bio || "";
  $("pAppearance").value = p.appearance || "";
  $("pVisualStyle").value = p.visualStyle || "";
  $("pVoiceStyle").value = p.voiceStyle || "";
  $("pPillars").value = Array.isArray(p.pillars) ? p.pillars.join(", ") : (p.pillars || "");
  $("pAvoid").value = p.avoidRules || "";
  $("pMasterPrompt").value = p.masterIdentityPrompt || "";

  const refsGrid = $("refsGrid");
  if (refs.length === 0) {
    refsGrid.innerHTML = `<div class="muted small" style="grid-column:1/-1;text-align:center;padding:12px;">Nenhuma foto de referência ainda. Suba 3 a 6 fotos da personagem acima.</div>`;
  } else {
    refsGrid.innerHTML = refs
      .map(
        (r) => `
      <div class="ref-item">
        <img src="${r.url}" alt="${escapeHtml(r.label)}" />
        <button class="ref-delete" data-ref-id="${r.id}" title="Remover">✕</button>
      </div>`
      )
      .join("");
    refsGrid.querySelectorAll(".ref-delete").forEach((btn) => {
      btn.addEventListener("click", () => deleteRefImage(btn.dataset.refId));
    });
  }
}

function renderStatsAndPosts() {
  const counts = { pauta: 0, imagem: 0, video: 0, pronto: 0 };
  for (const post of state.posts) {
    if (counts[post.status] !== undefined) counts[post.status]++;
  }
  $("statPauta").textContent = counts.pauta;
  $("statImagem").textContent = counts.imagem;
  $("statVideo").textContent = counts.video;
  $("statPronto").textContent = counts.pronto;
  $("navCountAll").textContent = state.posts.length;

  const filtered =
    state.filter === "all"
      ? state.posts
      : state.posts.filter((p) => p.status === state.filter);

  const grid = $("postsGrid");
  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="empty-state">
        <h3>Nenhum conteúdo nesta fila ainda</h3>
        <p>Clique em <strong>⚡ Gerar Lote Semanal</strong> para criar pautas completas com prompts e roteiros, ou crie uma pauta manual.</p>
      </div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((post) => {
      const imgs = Array.isArray(post.images) ? post.images : [];
      const vids = Array.isArray(post.videos) ? post.videos : [];
      const approved = imgs.find((i) => i.id === post.approvedImageId) || imgs[0];
      const latestVid = vids[vids.length - 1];

      let thumbHtml = `<div class="post-thumb-empty">📝 Sem mídia gerada ainda<br/>Clique para abrir o Estúdio</div>`;
      if (approved) {
        thumbHtml = `<img src="${approved.url}" alt="${escapeHtml(post.title)}" />`;
      } else if (latestVid) {
        thumbHtml = `<video src="${latestVid.url}" muted></video>`;
      }

      return `
      <article class="post-card" data-post-id="${post.id}">
        <div class="post-thumb">
          ${thumbHtml}
          <div class="thumb-badges">
            <span class="status-badge status-${post.status}">${statusLabel(post.status)}</span>
            <span class="status-badge">${escapeHtml(post.format || "Post")}</span>
          </div>
        </div>
        <div class="post-body">
          <div class="post-meta">
            <span>${escapeHtml(post.pillar || "Geral")}</span>
            <span>${escapeHtml(post.aspectRatio || "9:16")}</span>
          </div>
          <h3 class="post-title">${escapeHtml(post.title)}</h3>
          <p class="post-hook">${escapeHtml(post.hook || post.spokenScript || post.instagramCaption || "")}</p>
          <div class="post-footer">
            <span>🖼️ ${imgs.length} foto(s) · 🎥 ${vids.length} vídeo(s)</span>
            <span>Abrir →</span>
          </div>
        </div>
      </article>`;
    })
    .join("");

  grid.querySelectorAll(".post-card").forEach((card) => {
    card.addEventListener("click", () => openPostModal(card.dataset.postId));
  });
}

/* ==================== TABS & FILTERS ==================== */

function switchTab(tabName) {
  document.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

$("goToFactoryBtn").addEventListener("click", () => switchTab("factory"));

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    state.filter = chip.dataset.filter;
    renderStatsAndPosts();
  });
});

/* ==================== SETTINGS ==================== */

$("openSettingsBtn").addEventListener("click", () => {
  $("settingsModalBackdrop").classList.remove("hidden");
});

$("closeSettingsBtn").addEventListener("click", () => {
  $("settingsModalBackdrop").classList.add("hidden");
});

$("saveSettingsBtn").addEventListener("click", async () => {
  const btn = $("saveSettingsBtn");
  btn.disabled = true;
  try {
    await api("/api/config", {
      method: "POST",
      body: JSON.stringify({
        apiKey: $("cfgApiKey").value.trim(),
        textModel: $("cfgTextModel").value,
        imageModel: $("cfgImageModel").value,
        videoModel: $("cfgVideoModel").value,
      }),
    });
    await loadState();
    $("settingsModalBackdrop").classList.add("hidden");
    showToast("Configurações salvas com sucesso!", "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

$("testApiBtn").addEventListener("click", async () => {
  const btn = $("testApiBtn");
  btn.disabled = true;
  btn.textContent = "Testando...";
  try {
    // Save key first if user just typed it
    const keyVal = $("cfgApiKey").value.trim();
    if (keyVal && !keyVal.startsWith("••••")) {
      await api("/api/config", {
        method: "POST",
        body: JSON.stringify({ apiKey: keyVal }),
      });
    }
    const res = await api("/api/test-connection", { method: "POST" });
    await loadState();
    showToast(res.message || "Conexão OK!", "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "🔌 Testar Conexão";
  }
});

/* ==================== PERSONA & REFS ==================== */

$("savePersonaBtn").addEventListener("click", async () => {
  const btn = $("savePersonaBtn");
  btn.disabled = true;
  try {
    const pillars = $("pPillars")
      .value.split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const res = await api("/api/persona", {
      method: "POST",
      body: JSON.stringify({
        name: $("pName").value.trim(),
        handle: $("pHandle").value.trim(),
        niche: $("pNiche").value.trim(),
        bio: $("pBio").value.trim(),
        appearance: $("pAppearance").value.trim(),
        visualStyle: $("pVisualStyle").value.trim(),
        voiceStyle: $("pVoiceStyle").value.trim(),
        pillars,
        avoidRules: $("pAvoid").value.trim(),
        masterIdentityPrompt: $("pMasterPrompt").value.trim(),
      }),
    });
    state.persona = res.persona;
    renderPersona();
    showToast("Bíblia da Personagem salva!", "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
  }
});

async function uploadReferenceFiles(fileList) {
  for (const file of Array.from(fileList)) {
    if (!file.type.startsWith("image/")) continue;
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    try {
      const res = await api("/api/persona/refs", {
        method: "POST",
        body: JSON.stringify({
          label: file.name,
          mimeType: file.type,
          data: dataUrl,
        }),
      });
      state.persona.referenceImages = res.referenceImages;
      renderPersona();
      showToast(`Foto "${file.name}" adicionada!`, "success");
    } catch (err) {
      showToast(`Erro ao enviar ${file.name}: ${err.message}`, "error");
    }
  }
}

$("refFileInput").addEventListener("change", (e) => {
  if (e.target.files?.length) uploadReferenceFiles(e.target.files);
  e.target.value = "";
});

const dropzone = $("refDropzone");
dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropzone.style.borderColor = "var(--primary)";
});
dropzone.addEventListener("dragleave", () => {
  dropzone.style.borderColor = "";
});
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.style.borderColor = "";
  if (e.dataTransfer?.files?.length) uploadReferenceFiles(e.dataTransfer.files);
});

async function deleteRefImage(refId) {
  try {
    const res = await api(`/api/persona/refs/${encodeURIComponent(refId)}`, { method: "DELETE" });
    state.persona.referenceImages = res.referenceImages;
    renderPersona();
    showToast("Foto de referência removida.", "info");
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* ==================== CONTENT FACTORY ==================== */

$("generateBatchBtn").addEventListener("click", async () => {
  const btn = $("generateBatchBtn");
  const formats = Array.from(document.querySelectorAll(".batchFormat:checked")).map((c) => c.value);

  btn.disabled = true;
  btn.textContent = "⏳ Gerando pautas com Gemini...";
  try {
    const res = await api("/api/posts/generate-batch", {
      method: "POST",
      body: JSON.stringify({
        campaign: $("batchCampaign").value.trim(),
        count: Number($("batchCount").value),
        includeSpeaking: $("batchSpeaking").checked,
        formats,
      }),
    });
    state.posts = res.posts || [];
    renderStatsAndPosts();
    switchTab("pipeline");
    showToast(`${res.created?.length || 0} pautas geradas na Linha de Produção!`, "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "⚡ Gerar Lote via API";
  }
});

$("copyBatchPromptBtn").addEventListener("click", async () => {
  const p = state.persona || {};
  const count = Number($("batchCount").value) || 5;
  const campaign = $("batchCampaign").value.trim() || "Rotina semanal variada com foco em crescimento orgânico";
  const includeTalk = $("batchSpeaking").checked;
  const formats = Array.from(document.querySelectorAll(".batchFormat:checked")).map((c) => c.value);
  const formatsText = formats.length ? formats.join(", ") : "Reels com Fala, Reels Lifestyle, Foto Feed 4:5";

  const prompt = `Você é Diretor Criativo e Estrategista de Redes Sociais para a influenciadora de IA abaixo.

PERSONAGEM: ${p.name || "Lívia"} (${p.handle || "@livia"})
NICHO: ${p.niche || ""}
BIO: ${p.bio || ""}
PILARES: ${(p.pillars || []).join(", ")}
VOZ: ${p.voiceStyle || ""}
REGRAS DO QUE EVITAR: ${p.avoidRules || ""}

${p.masterIdentityPrompt ? `MASTER IDENTITY PROMPT (RESPEITE 100%):\n${p.masterIdentityPrompt}\n` : ""}
TAREFA:
Gere exatamente ${count} pautas para a campanha/tema: "${campaign}".
Formatos desejados: ${formatsText}.
Incluir falas curtas em PT-BR (6s-12s): ${includeTalk ? "SIM" : "Opcional"}.

RETORNE APENAS UM JSON VÁLIDO (sem texto fora do JSON) neste formato exato:
{
  "posts": [
    {
      "title": "Título curto da pauta",
      "format": "Reels com Fala | Reels Lifestyle | Foto Feed 4:5 | Carrossel | Stories",
      "pillar": "Pilar de conteúdo",
      "hook": "Gancho dos primeiros 2 segundos",
      "aspectRatio": "4:5 ou 9:16",
      "imagePrompt": "Em INGLÊS usando Scene Variables: LOCATION, ACTIVITY, CLOTHING, POSE, EXPRESSION, CAMERA, LIGHTING (estilo foto autêntica iPhone 15)",
      "videoPrompt": "Em INGLÊS descrevendo movimento natural de câmera e expressão",
      "spokenScript": "Fala natural em PT-BR (ou vazio)",
      "instagramCaption": "Legenda completa em PT-BR com CTA",
      "shortCaption": "Legenda curta para TikTok/Shorts",
      "hashtags": "#hashtag1 #hashtag2 #hashtag3 #hashtag4 #hashtag5"
    }
  ]
}`;

  await navigator.clipboard.writeText(prompt);
  showToast("Prompt do lote copiado! Cole no seu Gemini Chat e depois importe o JSON abaixo.", "success");
});

$("importBatchBtn").addEventListener("click", async () => {
  const raw = $("importBatchJson").value.trim();
  if (!raw) {
    showToast("Cole o JSON gerado pelo Gemini antes de importar.", "error");
    return;
  }
  const btn = $("importBatchBtn");
  btn.disabled = true;
  try {
    // Strip markdown ```json ... ``` fences if present
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const parsed = JSON.parse(cleaned);
    const res = await api("/api/posts/import-batch", {
      method: "POST",
      body: JSON.stringify(parsed),
    });
    state.posts = res.posts || [];
    $("importBatchJson").value = "";
    renderStatsAndPosts();
    switchTab("pipeline");
    showToast(`${res.created?.length || 0} pautas importadas com sucesso!`, "success");
  } catch (err) {
    showToast(`Erro ao importar JSON: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
  }
});

$("newManualPostBtn").addEventListener("click", async () => {
  try {
    const res = await api("/api/posts", {
      method: "POST",
      body: JSON.stringify({
        title: "Nova Pauta Manual",
        format: "Reels com Fala",
        aspectRatio: "9:16",
        pillar: (state.persona.pillars && state.persona.pillars[0]) || "Lifestyle",
      }),
    });
    state.posts = res.posts || [];
    renderStatsAndPosts();
    if (state.posts.length > 0) openPostModal(state.posts[0].id);
  } catch (err) {
    showToast(err.message, "error");
  }
});

/* ==================== POST STUDIO MODAL ==================== */

function openPostModal(postId) {
  const post = state.posts.find((p) => p.id === postId);
  if (!post) return;
  state.activePostId = postId;
  renderPostModal(post);
  $("postModalBackdrop").classList.remove("hidden");
}

function closePostModal() {
  state.activePostId = null;
  $("postModalBackdrop").classList.add("hidden");
}

$("closePostModalBtn").addEventListener("click", closePostModal);

function renderPostModal(post) {
  $("modalPostTitle").textContent = post.title || "Estúdio do Post";
  const badge = $("modalStatusBadge");
  badge.className = `status-badge status-${post.status}`;
  badge.textContent = statusLabel(post.status);

  $("modalStatusSelect").value = post.status || "pauta";
  $("mTitle").value = post.title || "";
  $("mFormat").value = post.format || "Reels com Fala";
  $("mAspect").value = post.aspectRatio || "9:16";
  $("mHook").value = post.hook || "";
  $("mImagePrompt").value = post.imagePrompt || "";
  $("mVideoPrompt").value = post.videoPrompt || "";
  $("mSpoken").value = post.spokenScript || "";
  $("mIgCaption").value = post.instagramCaption || "";
  $("mShortCaption").value = post.shortCaption || "";
  $("mHashtags").value = post.hashtags || "";

  // Render generated images
  const imgs = Array.isArray(post.images) ? post.images : [];
  const gallery = $("modalImagesGallery");
  if (imgs.length === 0) {
    gallery.innerHTML = `<div class="muted small" style="grid-column:1/-1;padding:12px 0;">Nenhuma imagem gerada ainda. Clique em <strong>🎨 Gerar Imagem</strong> para criar usando as fotos de referência.</div>`;
  } else {
    gallery.innerHTML = imgs
      .map((img) => {
        const isApproved = img.id === post.approvedImageId;
        return `
        <div class="gen-img-card ${isApproved ? "approved" : ""}">
          <a href="${img.url}" target="_blank" title="Abrir imagem completa">
            <img src="${img.url}" alt="Gerada" />
          </a>
          <div class="gen-img-actions">
            <button class="btn btn-sm ${isApproved ? "btn-primary" : "btn-secondary"} approve-img-btn" data-img-id="${img.id}">
              ${isApproved ? "✓ Aprovada" : "Aprovar"}
            </button>
            <a class="btn btn-sm btn-secondary" href="${img.url}" download="${img.fileName}">⬇</a>
          </div>
        </div>`;
      })
      .join("");

    gallery.querySelectorAll(".approve-img-btn").forEach((btn) => {
      btn.addEventListener("click", () => approveImage(post.id, btn.dataset.imgId));
    });
  }

  // Render generated videos
  const vids = Array.isArray(post.videos) ? post.videos : [];
  const vList = $("modalVideosList");
  if (vids.length === 0) {
    vList.innerHTML = `<div class="muted small" style="padding:10px 0;">Nenhum vídeo gerado ainda. Aprove uma imagem acima e clique em <strong>🎥 Gerar Vídeo</strong>.</div>`;
  } else {
    vList.innerHTML = vids
      .slice()
      .reverse()
      .map(
        (v) => `
      <div class="video-card">
        <video src="${v.url}" controls playsinline></video>
        <div class="video-card-footer">
          <span>${escapeHtml(v.aspectRatio)} · ${escapeHtml(v.duration)} · ${escapeHtml(v.resolution)}</span>
          <a class="btn btn-sm btn-secondary" href="${v.url}" download="${v.fileName}">⬇ Baixar MP4</a>
        </div>
      </div>`
      )
      .join("");
  }
}

async function saveActivePostEdits(silent = false) {
  if (!state.activePostId) return;
  const payload = {
    id: state.activePostId,
    status: $("modalStatusSelect").value,
    title: $("mTitle").value.trim(),
    format: $("mFormat").value,
    aspectRatio: $("mAspect").value,
    hook: $("mHook").value.trim(),
    imagePrompt: $("mImagePrompt").value.trim(),
    videoPrompt: $("mVideoPrompt").value.trim(),
    spokenScript: $("mSpoken").value.trim(),
    instagramCaption: $("mIgCaption").value.trim(),
    shortCaption: $("mShortCaption").value.trim(),
    hashtags: $("mHashtags").value.trim(),
  };
  const res = await api("/api/posts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  state.posts = res.posts || [];
  renderStatsAndPosts();
  const updated = state.posts.find((p) => p.id === state.activePostId);
  if (updated) renderPostModal(updated);
  if (!silent) showToast("Alterações salvas!", "success");
}

$("savePostEditsBtn").addEventListener("click", () => saveActivePostEdits(false).catch((e) => showToast(e.message, "error")));
$("modalStatusSelect").addEventListener("change", () => saveActivePostEdits(true).catch((e) => showToast(e.message, "error")));

$("deletePostBtn").addEventListener("click", async () => {
  if (!state.activePostId) return;
  if (!confirm("Tem certeza que deseja excluir esta pauta?")) return;
  try {
    const res = await api(`/api/posts/${encodeURIComponent(state.activePostId)}`, { method: "DELETE" });
    state.posts = res.posts || [];
    closePostModal();
    renderStatsAndPosts();
    showToast("Pauta excluída.", "info");
  } catch (err) {
    showToast(err.message, "error");
  }
});

async function approveImage(postId, imgId) {
  try {
    const res = await api("/api/posts", {
      method: "POST",
      body: JSON.stringify({ id: postId, approvedImageId: imgId }),
    });
    state.posts = res.posts || [];
    renderAll();
    showToast("Imagem aprovada como 1º frame para vídeo!", "success");
  } catch (err) {
    showToast(err.message, "error");
  }
}

$("generateImageBtn").addEventListener("click", async () => {
  if (!state.activePostId) return;
  const btn = $("generateImageBtn");
  btn.disabled = true;
  btn.textContent = "⏳ Gerando imagem...";
  try {
    await saveActivePostEdits(true);
    const res = await api(`/api/posts/${encodeURIComponent(state.activePostId)}/generate-image`, {
      method: "POST",
      body: JSON.stringify({
        model: $("imgModelSelect").value,
        aspectRatio: $("mAspect").value,
        imageSize: $("imgSizeSelect").value,
        prompt: $("mImagePrompt").value.trim(),
      }),
    });
    const idx = state.posts.findIndex((p) => p.id === state.activePostId);
    if (idx >= 0) state.posts[idx] = res.post;
    renderAll();
    showToast("Imagem gerada e salva em media/images/!", "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "🎨 Gerar Imagem";
  }
});

$("generateVideoBtn").addEventListener("click", async () => {
  if (!state.activePostId) return;
  const btn = $("generateVideoBtn");
  btn.disabled = true;
  btn.textContent = "⏳ Gerando vídeo (pode levar 1–3 min)...";
  try {
    await saveActivePostEdits(true);
    const res = await api(`/api/posts/${encodeURIComponent(state.activePostId)}/generate-video`, {
      method: "POST",
      body: JSON.stringify({
        aspectRatio: $("vidRatioSelect").value,
        duration: $("vidDurationSelect").value,
        resolution: $("vidResSelect").value,
        videoPrompt: $("mVideoPrompt").value.trim(),
        spokenScript: $("mSpoken").value.trim(),
      }),
    });
    const idx = state.posts.findIndex((p) => p.id === state.activePostId);
    if (idx >= 0) state.posts[idx] = res.post;
    renderAll();
    showToast("Vídeo gerado e salvo em media/videos/!", "success");
  } catch (err) {
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "🎥 Gerar Vídeo";
  }
});

/* ==================== CLIPBOARD & MANUAL UPLOAD & CHECKLIST ==================== */

$("copyFullImagePromptBtn").addEventListener("click", async () => {
  const master = (state.persona?.masterIdentityPrompt || "").trim();
  const scene = $("mImagePrompt").value.trim();
  const full = master
    ? `${master}\n\n---\nSCENE SPECIFICATION FOR THIS GENERATION:\n${scene}`
    : scene;
  await navigator.clipboard.writeText(full);
  showToast("Prompt completo (Master Identity + Cena) copiado! Cole no Gemini junto com as fotos de referência.", "success");
});

async function uploadPostMediaFiles(fileList, kind) {
  if (!state.activePostId) return;
  for (const file of Array.from(fileList)) {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    try {
      const res = await api(`/api/posts/${encodeURIComponent(state.activePostId)}/upload-media`, {
        method: "POST",
        body: JSON.stringify({
          kind,
          mimeType: file.type,
          fileName: file.name,
          data: dataUrl,
        }),
      });
      const idx = state.posts.findIndex((p) => p.id === state.activePostId);
      if (idx >= 0) state.posts[idx] = res.post;
      renderAll();
      showToast(`${kind === "video" ? "Vídeo" : "Foto"} "${file.name}" anexado ao post!`, "success");
    } catch (err) {
      showToast(`Erro ao subir ${file.name}: ${err.message}`, "error");
    }
  }
}

$("uploadPostImgInput").addEventListener("change", (e) => {
  if (e.target.files?.length) uploadPostMediaFiles(e.target.files, "image");
  e.target.value = "";
});

$("uploadPostVidInput").addEventListener("change", (e) => {
  if (e.target.files?.length) uploadPostMediaFiles(e.target.files, "video");
  e.target.value = "";
});

$("copyIgBtn").addEventListener("click", async () => {
  const txt = `${$("mIgCaption").value.trim()}\n\n${$("mHashtags").value.trim()}`.trim();
  await navigator.clipboard.writeText(txt);
  showToast("Legenda do Instagram copiada!", "success");
});

$("copyShortBtn").addEventListener("click", async () => {
  const txt = `${$("mShortCaption").value.trim()} ${$("mHashtags").value.trim()}`.trim();
  await navigator.clipboard.writeText(txt);
  showToast("Legenda curta copiada!", "success");
});

function initChecklist() {
  const todayKey = "studio_checklist_" + new Date().toISOString().slice(0, 10);
  const saved = JSON.parse(localStorage.getItem(todayKey) || "{}");
  document.querySelectorAll("#dailyChecklist input[type=checkbox]").forEach((cb) => {
    cb.checked = Boolean(saved[cb.dataset.check]);
    cb.addEventListener("change", () => {
      saved[cb.dataset.check] = cb.checked;
      localStorage.setItem(todayKey, JSON.stringify(saved));
    });
  });
}

initChecklist();
loadState();
