#!/usr/bin/env python3
"""
AI Influencer Studio — Local Production Server (Cross-platform: macOS / Linux / Windows)
Zero external dependencies (Python 3.9+ standard library only).
"""

import argparse
import base64
import datetime
import json
import os
import random
import re
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"
DATA_DIR = ROOT_DIR / "data"
MEDIA_DIR = ROOT_DIR / "media"
REFS_DIR = MEDIA_DIR / "refs"
IMAGES_DIR = MEDIA_DIR / "images"
VIDEOS_DIR = MEDIA_DIR / "videos"

for _d in (PUBLIC_DIR, DATA_DIR, MEDIA_DIR, REFS_DIR, IMAGES_DIR, VIDEOS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

CONFIG_PATH = DATA_DIR / "config.json"
PERSONA_PATH = DATA_DIR / "persona.json"
POSTS_PATH = DATA_DIR / "posts.json"

FILE_LOCK = threading.Lock()

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".svg": "image/svg+xml",
}


def get_default_persona():
    return {
        "name": "Nova Persona IA",
        "handle": "@suapersona.ia",
        "niche": "Lifestyle, moda, rotina e tecnologia",
        "bio": "Criadora digital focada em rotina estetica, dicas praticas e lifestyle autentico.",
        "appearance": "Mulher jovem de 24 anos, aparencia natural e fotogenica, pele realista com textura natural, expressao carismatica.",
        "visualStyle": "Fotografia editorial espontanea, luz natural dourada, lente 35mm f/1.8, profundidade de campo suave, textura realista de camera profissional, sem aspecto plastificado.",
        "voiceStyle": "Voz feminina jovem, natural, calorosa, ritmo dinamico de Reels, portugues do Brasil espontaneo.",
        "pillars": ["Rotina & Lifestyle", "Looks & Estilo", "Bastidores & Dicas", "Tendencias & Opiniao"],
        "platforms": ["Instagram Reels", "Instagram Feed", "TikTok", "YouTube Shorts"],
        "avoidRules": "Evitar texto borrado no fundo, maos deformadas, pele excessivamente lisa/artificial ou cenarios genericos.",
        "masterIdentityPrompt": "",
        "referenceImages": [],
    }


def get_default_config():
    return {
        "apiKey": "",
        "textModel": "gemini-4-hydrogen",
        "imageModel": "gemini-nano-banana-2.1",
        "videoModel": "gemini-omni-1.2-flash",
        "defaultAspect": "4:5",
        "defaultVideoRatio": "9:16",
        "defaultDuration": "10s",
        "defaultResolution": "720p",
    }


def read_json_file(path: Path, default):
    with FILE_LOCK:
        if path.is_file():
            try:
                raw = path.read_text(encoding="utf-8-sig")
                if raw.strip():
                    return json.loads(raw)
            except Exception as exc:
                print(f"[WARN] Falha ao ler {path}: {exc}")
        return json.loads(json.dumps(default))


def write_json_file(path: Path, data):
    with FILE_LOCK:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


# Initialize missing JSON files
if not CONFIG_PATH.is_file():
    write_json_file(CONFIG_PATH, get_default_config())
if not PERSONA_PATH.is_file():
    write_json_file(PERSONA_PATH, get_default_persona())
if not POSTS_PATH.is_file():
    write_json_file(POSTS_PATH, {"items": []})


def get_effective_api_key() -> str:
    cfg = read_json_file(CONFIG_PATH, get_default_config())
    key = (cfg.get("apiKey") or "").strip()
    if key:
        return key
    env_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    return env_key


def get_mime_extension(mime_type: str) -> str:
    m = (mime_type or "").lower()
    if "png" in m:
        return ".png"
    if "webp" in m:
        return ".webp"
    if "mp4" in m:
        return ".mp4"
    return ".jpg"


def invoke_gemini_interaction(body: dict, api_key: str) -> dict:
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY nao configurada. Clique em 'Configurar Gemini API' no topo do painel.")

    url = "https://generativelanguage.googleapis.com/v1/interactions"
    payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
            "Api-Revision": "2026-05-20",
        },
    )

    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=600, context=ctx) as resp:
            resp_text = resp.read().decode("utf-8")
            return json.loads(resp_text)
    except urllib.error.HTTPError as err:
        err_body = err.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini API erro ({err.code}): {err_body}") from err
    except urllib.error.URLError as err:
        raise RuntimeError(f"Erro de conexao com a Gemini API: {err.reason}") from err


def extract_model_content(interaction: dict, content_type: str) -> list:
    results = []
    if not isinstance(interaction, dict):
        return results
    for step in interaction.get("steps") or []:
        if step.get("type") == "model_output":
            for part in step.get("content") or []:
                if part.get("type") == content_type:
                    results.append(part)
    return results


def now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).astimezone().isoformat()


class StudioHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        print(f"[{self.log_date_time_string()}] {format % args}")

    def send_json(self, status_code: int, data: dict):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, file_path: Path):
        if not file_path.is_file():
            self.send_json(404, {"error": "Arquivo nao encontrado"})
            return
        ext = file_path.suffix.lower()
        mime = MIME_TYPES.get(ext, "application/octet-stream")
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        if not raw.strip():
            return {}
        return json.loads(raw)

    def _parsed_path(self) -> str:
        return urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)

    def do_GET(self):
        path = self._parsed_path()
        try:
            if path == "/api/state":
                cfg = read_json_file(CONFIG_PATH, get_default_config())
                persona = read_json_file(PERSONA_PATH, get_default_persona())
                posts_db = read_json_file(POSTS_PATH, {"items": []})
                api_key = get_effective_api_key()

                safe_cfg = dict(cfg)
                safe_cfg["apiKey"] = ("••••••••" + api_key[-4:]) if api_key else ""

                self.send_json(200, {
                    "hasApiKey": bool(api_key),
                    "config": safe_cfg,
                    "persona": persona,
                    "posts": list(posts_db.get("items") or []),
                })
                return

            m = re.match(r"^/media/(refs|images|videos)/([^/]+)$", path)
            if m:
                folder, file_name = m.group(1), os.path.basename(m.group(2))
                self.send_file(MEDIA_DIR / folder / file_name)
                return

            rel = "index.html" if path in ("", "/") else path.lstrip("/")
            rel = rel.replace("..", "")
            target = (PUBLIC_DIR / rel).resolve()
            if not str(target).startswith(str(PUBLIC_DIR.resolve())):
                self.send_json(403, {"error": "Acesso negado"})
                return
            self.send_file(target)
        except Exception as exc:
            print(f"[ERROR] GET {path}: {exc}")
            self.send_json(500, {"error": str(exc)})

    def do_POST(self):
        path = self._parsed_path()
        try:
            if path == "/api/config":
                body = self.read_json_body()
                cfg = read_json_file(CONFIG_PATH, get_default_config())

                new_key = body.get("apiKey")
                if isinstance(new_key, str) and new_key.strip() and not new_key.startswith("••••"):
                    cfg["apiKey"] = new_key.strip()

                for k in (
                    "textModel",
                    "imageModel",
                    "videoModel",
                    "defaultAspect",
                    "defaultVideoRatio",
                    "defaultDuration",
                    "defaultResolution",
                ):
                    if body.get(k):
                        cfg[k] = body[k]

                write_json_file(CONFIG_PATH, cfg)
                self.send_json(200, {"ok": True, "hasApiKey": bool(get_effective_api_key())})
                return

            if path == "/api/test-connection":
                api_key = get_effective_api_key()
                cfg = read_json_file(CONFIG_PATH, get_default_config())
                res = invoke_gemini_interaction(
                    {"model": cfg.get("textModel") or "gemini-3.5-flash-lite", "input": "Responda apenas: OK", "store": False},
                    api_key,
                )
                texts = extract_model_content(res, "text")
                reply = texts[0].get("text", "Conectado") if texts else "Conectado"
                self.send_json(200, {"ok": True, "message": f"Conexao OK! ({reply})"})
                return

            if path == "/api/persona":
                body = self.read_json_body()
                current = read_json_file(PERSONA_PATH, get_default_persona())
                current.update(body)
                write_json_file(PERSONA_PATH, current)
                self.send_json(200, {"ok": True, "persona": current})
                return

            if path == "/api/persona/refs":
                body = self.read_json_body()
                b64 = body.get("data") or ""
                mime = body.get("mimeType") or "image/jpeg"
                label = body.get("label") or "Referencia"
                if not b64.strip():
                    self.send_json(400, {"error": "Imagem vazia"})
                    return

                m = re.match(r"^data:([^;]+);base64,(.+)$", b64, flags=re.DOTALL)
                if m:
                    mime, b64 = m.group(1), m.group(2)

                ref_id = f"ref_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                ext = get_mime_extension(mime)
                file_name = f"{ref_id}{ext}"
                (REFS_DIR / file_name).write_bytes(base64.b64decode(b64))

                persona = read_json_file(PERSONA_PATH, get_default_persona())
                refs = list(persona.get("referenceImages") or [])
                new_ref = {
                    "id": ref_id,
                    "label": label,
                    "fileName": file_name,
                    "mimeType": mime,
                    "url": f"/media/refs/{file_name}",
                }
                refs.append(new_ref)
                persona["referenceImages"] = refs
                write_json_file(PERSONA_PATH, persona)
                self.send_json(200, {"ok": True, "ref": new_ref, "referenceImages": refs})
                return

            if path == "/api/posts/generate-batch":
                body = self.read_json_body()
                api_key = get_effective_api_key()
                cfg = read_json_file(CONFIG_PATH, get_default_config())
                persona = read_json_file(PERSONA_PATH, get_default_persona())

                count = int(body.get("count") or 5)
                campaign = body.get("campaign") or "Rotina semanal variada com foco em crescimento organico"
                include_talk = bool(body.get("includeSpeaking"))
                formats = body.get("formats") or []
                formats_text = ", ".join(formats) if formats else "Reels com Fala, Reels Lifestyle, Foto Feed 4:5"

                pillars_str = ", ".join(persona.get("pillars") or [])
                platforms_str = ", ".join(persona.get("platforms") or [])
                master_prompt = (persona.get("masterIdentityPrompt") or "").strip()
                master_block = (
                    f"\nMASTER IDENTITY PROMPT (OBRIGATORIO RESPEITAR 100%):\n{master_prompt}\n"
                    if master_prompt
                    else ""
                )

                sys_prompt = f"""Voce e um Diretor Criativo e Estrategista de Redes Sociais especialista em AI Influencers de altissima qualidade visual e engajamento organico (Instagram, TikTok e YouTube Shorts).

BIBLIA DA PERSONAGEM:
- Nome: {persona.get('name', '')} ({persona.get('handle', '')})
- Nicho: {persona.get('niche', '')}
- Bio/Personalidade: {persona.get('bio', '')}
- Aparencia fisica: {persona.get('appearance', '')}
- Estilo fotografico padrao: {persona.get('visualStyle', '')}
- Estilo de voz/fala: {persona.get('voiceStyle', '')}
- Pilares: {pillars_str}
- Plataformas: {platforms_str}
- Regras do que evitar: {persona.get('avoidRules', '')}
{master_block}
REGRAS DE QUALIDADE:
1. O campo 'imagePrompt' DEVE ser escrito em INGLES especificando claramente as variaveis de cena (LOCATION, ACTIVITY, CLOTHING, POSE, EXPRESSION, CAMERA, LIGHTING), respeitando o realismo fotografico e identidade definidos na Biblia/Master Identity Prompt, sem contradizer tracos fixos, tatuagens ou acessorios da personagem.
2. O campo 'videoPrompt' DEVE ser escrito em INGLES cinematografico natural descrevendo movimento suave de camera, expressoes naturais, gestos e ambiente, partindo da imagem aprovada como primeiro frame. Se houver fala ('spokenScript'), instrua o modelo de video a sincronizar a fala natural em portugues do Brasil com expressoes autenticas.
3. Legendas ('instagramCaption' e 'shortCaption') e 'spokenScript' devem ser em PORTUGUES DO BRASIL natural, envolvente, com gancho forte nos primeiros segundos e CTA."""

                talk_rule = (
                    "SIM, priorize falas curtas e naturais de 6 a 12 segundos"
                    if include_talk
                    else "Opcional, foco principal em cenas visuais/lifestyle"
                )
                user_prompt = (
                    f'Gere exatamente {count} pautas de conteudo otimizadas para a campanha/tema: "{campaign}".\n'
                    f"Formatos desejados: {formats_text}.\n"
                    f"Incluir roteiros de fala (para videos falados): {talk_rule}.\n"
                    f"Retorne um JSON valido seguindo exatamente o schema fornecido."
                )

                schema = {
                    "type": "object",
                    "properties": {
                        "posts": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "title": {"type": "string", "description": "Titulo curto e chamativo da pauta"},
                                    "format": {
                                        "type": "string",
                                        "enum": ["Reels com Fala", "Reels Lifestyle", "Foto Feed 4:5", "Carrossel", "Stories"],
                                    },
                                    "pillar": {"type": "string", "description": "Pilar de conteudo"},
                                    "hook": {"type": "string", "description": "Gancho dos primeiros 2 segundos ou frase de impacto"},
                                    "aspectRatio": {"type": "string", "enum": ["4:5", "9:16", "1:1"]},
                                    "imagePrompt": {"type": "string", "description": "Prompt detalhado em ingles para gerar a foto base com consistencia da personagem"},
                                    "videoPrompt": {"type": "string", "description": "Prompt cinematografico em ingles para animar a foto em video"},
                                    "spokenScript": {"type": "string", "description": "Fala curta em PT-BR para o video (ou vazio se for apenas visual)"},
                                    "instagramCaption": {"type": "string", "description": "Legenda completa para Instagram com CTA"},
                                    "shortCaption": {"type": "string", "description": "Legenda curta para TikTok e YouTube Shorts"},
                                    "hashtags": {"type": "string", "description": "5 a 8 hashtags relevantes"},
                                },
                                "required": [
                                    "title", "format", "pillar", "hook", "aspectRatio",
                                    "imagePrompt", "videoPrompt", "spokenScript",
                                    "instagramCaption", "shortCaption", "hashtags",
                                ],
                            },
                        }
                    },
                    "required": ["posts"],
                }

                res = invoke_gemini_interaction(
                    {
                        "model": cfg.get("textModel") or "gemini-4-hydrogen",
                        "system_instruction": sys_prompt,
                        "input": user_prompt,
                        "response_format": {
                            "type": "text",
                            "mime_type": "application/json",
                            "schema": schema,
                        },
                        "store": False,
                    },
                    api_key,
                )

                texts = extract_model_content(res, "text")
                if not texts:
                    raise RuntimeError("O modelo nao retornou texto estruturado.")
                parsed = json.loads(texts[0]["text"])

                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])
                created = []
                for p in parsed.get("posts") or []:
                    new_post = {
                        "id": f"post_{int(time.time() * 1000)}_{random.randint(1000, 9999)}",
                        "createdAt": now_iso(),
                        "status": "pauta",
                        "title": p.get("title", ""),
                        "format": p.get("format", "Reels com Fala"),
                        "pillar": p.get("pillar", ""),
                        "hook": p.get("hook", ""),
                        "aspectRatio": p.get("aspectRatio", "9:16"),
                        "imagePrompt": p.get("imagePrompt", ""),
                        "videoPrompt": p.get("videoPrompt", ""),
                        "spokenScript": p.get("spokenScript", ""),
                        "instagramCaption": p.get("instagramCaption", ""),
                        "shortCaption": p.get("shortCaption", ""),
                        "hashtags": p.get("hashtags", ""),
                        "images": [],
                        "approvedImageId": "",
                        "videos": [],
                    }
                    created.append(new_post)

                posts_db["items"] = created + items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "created": created, "posts": posts_db["items"]})
                return

            if path == "/api/posts/import-batch":
                body = self.read_json_body()
                raw_list = body if isinstance(body, list) else (body.get("posts") if isinstance(body, dict) else [])
                if not isinstance(raw_list, list) or not raw_list:
                    self.send_json(400, {"error": 'Nenhuma pauta encontrada no JSON. Envie um array ou { "posts": [...] }.'})
                    return

                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])
                created = []
                for p in raw_list:
                    if not isinstance(p, dict):
                        continue
                    created.append({
                        "id": f"post_{int(time.time() * 1000)}_{random.randint(1000, 9999)}",
                        "createdAt": now_iso(),
                        "status": "pauta",
                        "title": p.get("title") or "Nova Pauta Importada",
                        "format": p.get("format") or "Reels com Fala",
                        "pillar": p.get("pillar") or "Lifestyle",
                        "hook": p.get("hook") or "",
                        "aspectRatio": p.get("aspectRatio") or "9:16",
                        "imagePrompt": p.get("imagePrompt") or "",
                        "videoPrompt": p.get("videoPrompt") or "",
                        "spokenScript": p.get("spokenScript") or "",
                        "instagramCaption": p.get("instagramCaption") or "",
                        "shortCaption": p.get("shortCaption") or "",
                        "hashtags": p.get("hashtags") or "",
                        "images": [],
                        "approvedImageId": "",
                        "videos": [],
                    })

                posts_db["items"] = created + items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "created": created, "posts": posts_db["items"]})
                return

            m_up = re.match(r"^/api/posts/([^/]+)/upload-media$", path)
            if m_up:
                post_id = m_up.group(1)
                body = self.read_json_body()
                kind = "video" if body.get("kind") == "video" else "image"
                b64 = body.get("data") or ""
                mime = body.get("mimeType") or ("video/mp4" if kind == "video" else "image/jpeg")
                if not str(b64).strip():
                    self.send_json(400, {"error": "Arquivo vazio"})
                    return

                m_data = re.match(r"^data:([^;]+);base64,(.+)$", str(b64), flags=re.DOTALL)
                if m_data:
                    mime, b64 = m_data.group(1), m_data.group(2)

                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])
                target_idx = next((i for i, it in enumerate(items) if it.get("id") == post_id), -1)
                if target_idx < 0:
                    self.send_json(404, {"error": "Post nao encontrado"})
                    return

                post = items[target_idx]
                ext = ".mp4" if kind == "video" else get_mime_extension(mime)
                prefix = "vid" if kind == "video" else "img"
                folder = "videos" if kind == "video" else "images"
                target_dir = VIDEOS_DIR if kind == "video" else IMAGES_DIR
                media_id = f"{prefix}_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                file_name = f"{media_id}{ext}"
                (target_dir / file_name).write_bytes(base64.b64decode(b64))

                new_media = {
                    "id": media_id,
                    "fileName": file_name,
                    "mimeType": mime,
                    "url": f"/media/{folder}/{file_name}",
                    "model": "upload-manual",
                    "aspectRatio": post.get("aspectRatio") or ("9:16" if kind == "video" else "4:5"),
                    "createdAt": now_iso(),
                }
                if kind == "video":
                    new_media["duration"] = "manual"
                    new_media["resolution"] = "upload"
                    post["videos"] = list(post.get("videos") or []) + [new_media]
                    post["status"] = "video"
                else:
                    post["images"] = list(post.get("images") or []) + [new_media]
                    if not post.get("approvedImageId"):
                        post["approvedImageId"] = media_id
                    if post.get("status") == "pauta":
                        post["status"] = "imagem"

                items[target_idx] = post
                posts_db["items"] = items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "media": new_media, "post": post})
                return

            if path == "/api/posts":
                body = self.read_json_body()
                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])

                if body.get("id"):
                    updated = False
                    for i, item in enumerate(items):
                        if item.get("id") == body["id"]:
                            items[i].update(body)
                            updated = True
                            break
                    if not updated:
                        self.send_json(404, {"error": "Post nao encontrado"})
                        return
                else:
                    new_post = {
                        "id": f"post_{int(time.time() * 1000)}_{random.randint(1000, 9999)}",
                        "createdAt": now_iso(),
                        "status": body.get("status") or "pauta",
                        "title": body.get("title") or "Nova Pauta",
                        "format": body.get("format") or "Reels com Fala",
                        "pillar": body.get("pillar") or "Lifestyle",
                        "hook": body.get("hook") or "",
                        "aspectRatio": body.get("aspectRatio") or "9:16",
                        "imagePrompt": body.get("imagePrompt") or "",
                        "videoPrompt": body.get("videoPrompt") or "",
                        "spokenScript": body.get("spokenScript") or "",
                        "instagramCaption": body.get("instagramCaption") or "",
                        "shortCaption": body.get("shortCaption") or "",
                        "hashtags": body.get("hashtags") or "",
                        "images": [],
                        "approvedImageId": "",
                        "videos": [],
                    }
                    items = [new_post] + items

                posts_db["items"] = items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "posts": items})
                return

            m_img = re.match(r"^/api/posts/([^/]+)/generate-image$", path)
            if m_img:
                post_id = m_img.group(1)
                body = self.read_json_body()
                api_key = get_effective_api_key()
                cfg = read_json_file(CONFIG_PATH, get_default_config())
                persona = read_json_file(PERSONA_PATH, get_default_persona())
                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])

                target_idx = next((i for i, it in enumerate(items) if it.get("id") == post_id), -1)
                if target_idx < 0:
                    self.send_json(404, {"error": "Post nao encontrado"})
                    return

                post = items[target_idx]
                model = body.get("model") or cfg.get("imageModel") or "gemini-nano-banana-2.1"
                aspect_ratio = body.get("aspectRatio") or post.get("aspectRatio") or cfg.get("defaultAspect") or "4:5"
                image_size = str(body.get("imageSize") or "1K").upper()
                prompt_text = body.get("prompt") or post.get("imagePrompt") or ""

                input_parts = []
                refs = list(persona.get("referenceImages") or [])
                for ref in refs[:6]:
                    ref_path = REFS_DIR / ref["fileName"]
                    if ref_path.is_file():
                        b64 = base64.b64encode(ref_path.read_bytes()).decode("ascii")
                        input_parts.append({
                            "type": "image",
                            "data": b64,
                            "mime_type": ref.get("mimeType") or "image/jpeg",
                        })

                master_prompt = (persona.get("masterIdentityPrompt") or "").strip()
                if master_prompt:
                    full_prompt = f"{master_prompt}\n\n---\nSCENE SPECIFICATION FOR THIS GENERATION:\n{prompt_text}"
                else:
                    if input_parts:
                        identity_prefix = (
                            "Use the exact person shown in the reference images above, preserving her exact face, "
                            "facial features, hair, skin tone, and identity with 100% consistency. "
                        )
                    else:
                        identity_prefix = f"Subject appearance: {persona.get('appearance', '')}. "
                    full_prompt = (
                        f"{identity_prefix}{prompt_text}\n"
                        f"Photography style: {persona.get('visualStyle', '')}\n"
                        f"Avoid: {persona.get('avoidRules', '')}"
                    )

                input_parts.append({"type": "text", "text": full_prompt})

                res = invoke_gemini_interaction(
                    {
                        "model": model,
                        "input": input_parts,
                        "response_format": {
                            "type": "image",
                            "aspect_ratio": aspect_ratio,
                            "image_size": image_size,
                        },
                        "store": False,
                    },
                    api_key,
                )

                img_parts = extract_model_content(res, "image")
                if not img_parts:
                    raise RuntimeError("Nenhuma imagem foi retornada pela API. Tente ajustar o prompt.")

                img_part = img_parts[0]
                mime = img_part.get("mime_type") or "image/png"
                ext = get_mime_extension(mime)
                img_id = f"img_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                file_name = f"{img_id}{ext}"
                (IMAGES_DIR / file_name).write_bytes(base64.b64decode(img_part["data"]))

                new_img = {
                    "id": img_id,
                    "fileName": file_name,
                    "mimeType": mime,
                    "url": f"/media/images/{file_name}",
                    "model": model,
                    "aspectRatio": aspect_ratio,
                    "createdAt": now_iso(),
                }

                post_images = list(post.get("images") or [])
                post_images.append(new_img)
                post["images"] = post_images
                if not post.get("approvedImageId"):
                    post["approvedImageId"] = img_id
                if post.get("status") == "pauta":
                    post["status"] = "imagem"

                items[target_idx] = post
                posts_db["items"] = items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "image": new_img, "post": post})
                return

            m_vid = re.match(r"^/api/posts/([^/]+)/generate-video$", path)
            if m_vid:
                post_id = m_vid.group(1)
                body = self.read_json_body()
                api_key = get_effective_api_key()
                cfg = read_json_file(CONFIG_PATH, get_default_config())
                persona = read_json_file(PERSONA_PATH, get_default_persona())
                posts_db = read_json_file(POSTS_PATH, {"items": []})
                items = list(posts_db.get("items") or [])

                target_idx = next((i for i, it in enumerate(items) if it.get("id") == post_id), -1)
                if target_idx < 0:
                    self.send_json(404, {"error": "Post nao encontrado"})
                    return

                post = items[target_idx]
                model = body.get("model") or cfg.get("videoModel") or "gemini-omni-1.2-flash"
                aspect_ratio = body.get("aspectRatio") or cfg.get("defaultVideoRatio") or "9:16"
                duration = body.get("duration") or cfg.get("defaultDuration") or "10s"
                resolution = body.get("resolution") or cfg.get("defaultResolution") or "720p"
                video_prompt = body.get("videoPrompt") or post.get("videoPrompt") or ""
                spoken = body["spokenScript"] if "spokenScript" in body else (post.get("spokenScript") or "")
                image_id = body.get("imageId") or post.get("approvedImageId")

                input_parts = []
                post_imgs = list(post.get("images") or [])
                first_frame = next((im for im in post_imgs if im.get("id") == image_id), None)
                if not first_frame and post_imgs:
                    first_frame = post_imgs[0]

                if first_frame:
                    fp = IMAGES_DIR / first_frame["fileName"]
                    if fp.is_file():
                        b64 = base64.b64encode(fp.read_bytes()).decode("ascii")
                        input_parts.append({
                            "type": "image",
                            "data": b64,
                            "mime_type": first_frame.get("mimeType") or "image/jpeg",
                        })

                dialogue_block = ""
                if spoken and spoken.strip():
                    dialogue_block = (
                        f'\nSpoken dialogue (Brazilian Portuguese, natural lip-sync, '
                        f'voice style: {persona.get("voiceStyle", "")}): "{spoken.strip()}"'
                    )

                full_video_prompt = (
                    "Animate smoothly starting from the provided first frame, keeping the woman's exact face, "
                    f"outfit, lighting, and environment consistent. {video_prompt}{dialogue_block}"
                )
                input_parts.append({"type": "text", "text": full_video_prompt})

                res = invoke_gemini_interaction(
                    {
                        "model": model,
                        "input": input_parts,
                        "response_format": {
                            "type": "video",
                            "aspect_ratio": aspect_ratio,
                            "duration": duration,
                            "resolution": resolution,
                        },
                        "store": False,
                    },
                    api_key,
                )

                vid_parts = extract_model_content(res, "video")
                if not vid_parts:
                    raise RuntimeError(
                        "Nenhum video foi retornado pela API. Verifique se o modelo gemini-omni-1.2-flash esta habilitado na sua conta."
                    )

                vid_part = vid_parts[0]
                vid_id = f"vid_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                file_name = f"{vid_id}.mp4"
                (VIDEOS_DIR / file_name).write_bytes(base64.b64decode(vid_part["data"]))

                new_vid = {
                    "id": vid_id,
                    "fileName": file_name,
                    "mimeType": "video/mp4",
                    "url": f"/media/videos/{file_name}",
                    "model": model,
                    "aspectRatio": aspect_ratio,
                    "duration": duration,
                    "resolution": resolution,
                    "createdAt": now_iso(),
                }

                post_videos = list(post.get("videos") or [])
                post_videos.append(new_vid)
                post["videos"] = post_videos
                post["status"] = "video"

                items[target_idx] = post
                posts_db["items"] = items
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "video": new_vid, "post": post})
                return

            self.send_json(404, {"error": "Rota nao encontrada"})
        except Exception as exc:
            print(f"[ERROR] POST {path}: {exc}")
            self.send_json(500, {"error": str(exc)})

    def do_DELETE(self):
        path = self._parsed_path()
        try:
            m_ref = re.match(r"^/api/persona/refs/([^/]+)$", path)
            if m_ref:
                ref_id = m_ref.group(1)
                persona = read_json_file(PERSONA_PATH, get_default_persona())
                kept = []
                for r in persona.get("referenceImages") or []:
                    if r.get("id") == ref_id:
                        fp = REFS_DIR / os.path.basename(r.get("fileName", ""))
                        if fp.is_file():
                            fp.unlink()
                    else:
                        kept.append(r)
                persona["referenceImages"] = kept
                write_json_file(PERSONA_PATH, persona)
                self.send_json(200, {"ok": True, "referenceImages": kept})
                return

            m_post = re.match(r"^/api/posts/([^/]+)$", path)
            if m_post:
                post_id = m_post.group(1)
                posts_db = read_json_file(POSTS_PATH, {"items": []})
                kept = [it for it in (posts_db.get("items") or []) if it.get("id") != post_id]
                posts_db["items"] = kept
                write_json_file(POSTS_PATH, posts_db)
                self.send_json(200, {"ok": True, "posts": kept})
                return

            self.send_json(404, {"error": "Rota nao encontrada"})
        except Exception as exc:
            print(f"[ERROR] DELETE {path}: {exc}")
            self.send_json(500, {"error": str(exc)})


def main():
    parser = argparse.ArgumentParser(description="AI Influencer Studio local server")
    parser.add_argument("--port", type=int, default=3847, help="Port to listen on (default: 3847)")
    args = parser.parse_args()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), StudioHandler)
    print("")
    print("==========================================================")
    print(f"  AI Influencer Studio rodando em: http://localhost:{args.port}/")
    print("  Pressione Ctrl+C para encerrar.")
    print("==========================================================")
    print("")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor encerrado.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
