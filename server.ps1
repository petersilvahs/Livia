param(
    [int]$Port = 3847
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RootDir   = $PSScriptRoot
$PublicDir = Join-Path $RootDir "public"
$DataDir   = Join-Path $RootDir "data"
$MediaDir  = Join-Path $RootDir "media"
$RefsDir   = Join-Path $MediaDir "refs"
$ImagesDir = Join-Path $MediaDir "images"
$VideosDir = Join-Path $MediaDir "videos"

foreach ($dir in @($PublicDir, $DataDir, $MediaDir, $RefsDir, $ImagesDir, $VideosDir)) {
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
}

$ConfigPath  = Join-Path $DataDir "config.json"
$PersonaPath = Join-Path $DataDir "persona.json"
$PostsPath   = Join-Path $DataDir "posts.json"

function Read-JsonFile {
    param([string]$Path, $Default)
    if (Test-Path $Path) {
        try {
            $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
            if (-not [string]::IsNullOrWhiteSpace($raw)) {
                return ($raw | ConvertFrom-Json -AsHashtable)
            }
        } catch {
            Write-Warning "Falha ao ler $Path : $_"
        }
    }
    return $Default
}

function Write-JsonFile {
    param([string]$Path, $Object)
    $json = $Object | ConvertTo-Json -Depth 20
    [System.IO.File]::WriteAllText($Path, $json, [System.Text.Encoding]::UTF8)
}

function Get-DefaultPersona {
    return @{
        name            = "Nova Persona IA"
        handle          = "@suapersona.ia"
        niche           = "Lifestyle, moda, rotina e tecnologia"
        bio             = "Criadora digital focada em rotina estetica, dicas praticas e lifestyle autentico."
        appearance      = "Mulher jovem de 24 anos, aparencia natural e fotogenica, pele realista com textura natural, expressao carismatica."
        visualStyle     = "Fotografia editorial espontanea, luz natural dourada, lente 35mm f/1.8, profundidade de campo suave, textura realista de camera profissional, sem aspecto plastificado."
        voiceStyle      = "Voz feminina jovem, natural, calorosa, ritmo dinamico de Reels, portugues do Brasil espontaneo."
        pillars         = @("Rotina & Lifestyle", "Looks & Estilo", "Bastidores & Dicas", "Tendencias & Opiniao")
        platforms       = @("Instagram Reels", "Instagram Feed", "TikTok", "YouTube Shorts")
        avoidRules           = "Evitar texto borrado no fundo, maos deformadas, pele excessivamente lisa/artificial ou cenarios genericos."
        masterIdentityPrompt = ""
        referenceImages      = @()
    }
}

function Get-DefaultConfig {
    return @{
        apiKey            = ""
        textModel         = "gemini-4-hydrogen"
        imageModel        = "gemini-nano-banana-2.1"
        videoModel        = "gemini-omni-1.2-flash"
        defaultAspect     = "4:5"
        defaultVideoRatio = "9:16"
        defaultDuration   = "10s"
        defaultResolution = "720p"
    }
}

# Initialize data files if missing
if (-not (Test-Path $ConfigPath))  { Write-JsonFile $ConfigPath (Get-DefaultConfig) }
if (-not (Test-Path $PersonaPath)) { Write-JsonFile $PersonaPath (Get-DefaultPersona) }
if (-not (Test-Path $PostsPath))   { Write-JsonFile $PostsPath @{ items = @() } }

function Get-EffectiveApiKey {
    $cfg = Read-JsonFile $ConfigPath (Get-DefaultConfig)
    if ($cfg.apiKey -and -not [string]::IsNullOrWhiteSpace($cfg.apiKey)) {
        return $cfg.apiKey.Trim()
    }
    if ($env:GEMINI_API_KEY -and -not [string]::IsNullOrWhiteSpace($env:GEMINI_API_KEY)) {
        return $env:GEMINI_API_KEY.Trim()
    }
    return ""
}

# Reusable HttpClient with 10-minute timeout for video generation
$script:HttpClient = [System.Net.Http.HttpClient]::new()
$script:HttpClient.Timeout = [TimeSpan]::FromMinutes(10)

function Invoke-GeminiInteraction {
    param(
        [hashtable]$Body,
        [string]$ApiKey
    )
    if ([string]::IsNullOrWhiteSpace($ApiKey)) {
        throw "GEMINI_API_KEY nao configurada. Clique em 'Configurar API' no topo do painel."
    }

    $url = "https://generativelanguage.googleapis.com/v1/interactions"
    $jsonBody = $Body | ConvertTo-Json -Depth 20 -Compress

    $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Post, $url)
    $request.Headers.Add("x-goog-api-key", $ApiKey)
    $request.Headers.Add("Api-Revision", "2026-05-20")
    $request.Content = [System.Net.Http.StringContent]::new($jsonBody, [System.Text.Encoding]::UTF8, "application/json")

    $response = $script:HttpClient.SendAsync($request).GetAwaiter().GetResult()
    $respText = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()

    if (-not $response.IsSuccessStatusCode) {
        throw "Gemini API erro ($([int]$response.StatusCode)): $respText"
    }

    return ($respText | ConvertFrom-Json -AsHashtable)
}

function Extract-ModelContent {
    param($Interaction, [string]$ContentType)
    $results = @()
    if ($Interaction -and $Interaction.ContainsKey("steps") -and $Interaction.steps) {
        foreach ($step in $Interaction.steps) {
            if ($step.type -eq "model_output" -and $step.content) {
                foreach ($part in $step.content) {
                    if ($part.type -eq $ContentType) {
                        $results += $part
                    }
                }
            }
        }
    }
    return $results
}

function Send-JsonResponse {
    param($Response, [int]$StatusCode, $Data)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = "application/json; charset=utf-8"
    $Response.Headers.Add("Cache-Control", "no-store")
    $json = $Data | ConvertTo-Json -Depth 20
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.OutputStream.Close()
}

function Send-FileResponse {
    param($Response, [string]$FilePath)
    if (-not (Test-Path $FilePath -PathType Leaf)) {
        Send-JsonResponse $Response 404 @{ error = "Arquivo nao encontrado" }
        return
    }
    $ext = [System.IO.Path]::GetExtension($FilePath).ToLowerInvariant()
    $mime = switch ($ext) {
        ".html" { "text/html; charset=utf-8" }
        ".css"  { "text/css; charset=utf-8" }
        ".js"   { "application/javascript; charset=utf-8" }
        ".json" { "application/json; charset=utf-8" }
        ".png"  { "image/png" }
        ".jpg"  { "image/jpeg" }
        ".jpeg" { "image/jpeg" }
        ".webp" { "image/webp" }
        ".mp4"  { "video/mp4" }
        ".svg"  { "image/svg+xml" }
        default { "application/octet-stream" }
    }
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $Response.StatusCode = 200
    $Response.ContentType = $mime
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.OutputStream.Close()
}

function Read-RequestBodyJson {
    param($Request)
    $reader = [System.IO.StreamReader]::new($Request.InputStream, [System.Text.Encoding]::UTF8)
    $raw = $reader.ReadToEnd()
    $reader.Close()
    if ([string]::IsNullOrWhiteSpace($raw)) { return @{} }
    return ($raw | ConvertFrom-Json -AsHashtable)
}

function Get-MimeExtension {
    param([string]$MimeType)
    switch -Regex ($MimeType) {
        "png"  { return ".png" }
        "webp" { return ".webp" }
        "mp4"  { return ".mp4" }
        default { return ".jpg" }
    }
}

$listener = [System.Net.HttpListener]::new()
$prefix = "http://localhost:$Port/"
$listener.Prefixes.Add($prefix)
$listener.Start()

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  AI Influencer Studio rodando em: $prefix" -ForegroundColor Green
Write-Host "  Pressione Ctrl+C para encerrar." -ForegroundColor DarkGray
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

try {
    while ($listener.IsListening) {
        $context  = $listener.GetContext()
        $request  = $context.Request
        $response = $context.Response
        $method   = $request.HttpMethod
        $path     = $request.Url.AbsolutePath

        try {
            # --- API ROUTES ---
            if ($method -eq "GET" -and $path -eq "/api/state") {
                $cfg     = Read-JsonFile $ConfigPath (Get-DefaultConfig)
                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $apiKey  = Get-EffectiveApiKey

                $safeCfg = $cfg.Clone()
                $safeCfg.apiKey = if ($apiKey) { "••••••••" + $apiKey.Substring([Math]::Max(0, $apiKey.Length - 4)) } else { "" }

                Send-JsonResponse $response 200 @{
                    hasApiKey = (-not [string]::IsNullOrWhiteSpace($apiKey))
                    config    = $safeCfg
                    persona   = $persona
                    posts     = @($postsDb.items)
                }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/config") {
                $body = Read-RequestBodyJson $request
                $cfg  = Read-JsonFile $ConfigPath (Get-DefaultConfig)

                if ($body.ContainsKey("apiKey") -and $body.apiKey -and -not $body.apiKey.StartsWith("••••")) {
                    $cfg.apiKey = $body.apiKey.Trim()
                }
                foreach ($k in @("textModel", "imageModel", "videoModel", "defaultAspect", "defaultVideoRatio", "defaultDuration", "defaultResolution")) {
                    if ($body.ContainsKey($k) -and $body[$k]) { $cfg[$k] = $body[$k] }
                }
                Write-JsonFile $ConfigPath $cfg
                Send-JsonResponse $response 200 @{ ok = $true; hasApiKey = (-not [string]::IsNullOrWhiteSpace((Get-EffectiveApiKey))) }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/test-connection") {
                $apiKey = Get-EffectiveApiKey
                $cfg    = Read-JsonFile $ConfigPath (Get-DefaultConfig)
                $res = Invoke-GeminiInteraction -ApiKey $apiKey -Body @{
                    model = if ($cfg.textModel) { $cfg.textModel } else { "gemini-3.5-flash-lite" }
                    input = "Responda apenas: OK"
                    store = $false
                }
                $texts = Extract-ModelContent $res "text"
                $reply = if ($texts.Count -gt 0) { $texts[0].text } else { "Conectado" }
                Send-JsonResponse $response 200 @{ ok = $true; message = "Conexao OK! ($reply)" }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/persona") {
                $body = Read-RequestBodyJson $request
                $current = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                foreach ($key in $body.Keys) {
                    $current[$key] = $body[$key]
                }
                Write-JsonFile $PersonaPath $current
                Send-JsonResponse $response 200 @{ ok = $true; persona = $current }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/persona/refs") {
                $body = Read-RequestBodyJson $request
                $b64  = $body.data
                $mime = if ($body.mimeType) { $body.mimeType } else { "image/jpeg" }
                $label = if ($body.label) { $body.label } else { "Referencia" }
                if ([string]::IsNullOrWhiteSpace($b64)) {
                    Send-JsonResponse $response 400 @{ error = "Imagem vazia" }
                    continue
                }
                if ($b64 -match "^data:([^;]+);base64,(.+)$") {
                    $mime = $Matches[1]
                    $b64  = $Matches[2]
                }
                $id = "ref_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 100 -Maximum 999)
                $ext = Get-MimeExtension $mime
                $fileName = "$id$ext"
                $fullPath = Join-Path $RefsDir $fileName
                [System.IO.File]::WriteAllBytes($fullPath, [Convert]::FromBase64String($b64))

                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                $refs = @($persona.referenceImages)
                $newRef = @{
                    id       = $id
                    label    = $label
                    fileName = $fileName
                    mimeType = $mime
                    url      = "/media/refs/$fileName"
                }
                $refs += $newRef
                $persona.referenceImages = $refs
                Write-JsonFile $PersonaPath $persona
                Send-JsonResponse $response 200 @{ ok = $true; ref = $newRef; referenceImages = $refs }
                continue
            }

            if ($method -eq "DELETE" -and $path -match "^/api/persona/refs/([^/]+)$") {
                $refId = $Matches[1]
                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                $kept = @()
                foreach ($r in @($persona.referenceImages)) {
                    if ($r.id -eq $refId) {
                        $fp = Join-Path $RefsDir $r.fileName
                        if (Test-Path $fp) { Remove-Item $fp -Force }
                    } else {
                        $kept += $r
                    }
                }
                $persona.referenceImages = $kept
                Write-JsonFile $PersonaPath $persona
                Send-JsonResponse $response 200 @{ ok = $true; referenceImages = $kept }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/posts/generate-batch") {
                $body    = Read-RequestBodyJson $request
                $apiKey  = Get-EffectiveApiKey
                $cfg     = Read-JsonFile $ConfigPath (Get-DefaultConfig)
                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)

                $count       = if ($body.count) { [int]$body.count } else { 5 }
                $campaign    = if ($body.campaign) { $body.campaign } else { "Rotina semanal variada com foco em crescimento organico" }
                $includeTalk = [bool]$body.includeSpeaking
                $formatsText = if ($body.formats -and $body.formats.Count -gt 0) { ($body.formats -join ", ") } else { "Reels com Fala, Reels Lifestyle, Foto Feed 4:5" }

                $pillarsStr = (@($persona.pillars) -join ", ")
                $platformsStr = (@($persona.platforms) -join ", ")
                $masterBlock = if ($persona.masterIdentityPrompt -and -not [string]::IsNullOrWhiteSpace($persona.masterIdentityPrompt)) {
                    "`nMASTER IDENTITY PROMPT (OBRIGATORIO RESPEITAR 100%):`n$($persona.masterIdentityPrompt)`n"
                } else { "" }

                $sysPrompt = @"
Voce e um Diretor Criativo e Estrategista de Redes Sociais especialista em AI Influencers de altissima qualidade visual e engajamento organico (Instagram, TikTok e YouTube Shorts).

BIBLIA DA PERSONAGEM:
- Nome: $($persona.name) ($($persona.handle))
- Nicho: $($persona.niche)
- Bio/Personalidade: $($persona.bio)
- Aparencia fisica: $($persona.appearance)
- Estilo fotografico padrao: $($persona.visualStyle)
- Estilo de voz/fala: $($persona.voiceStyle)
- Pilares: $pillarsStr
- Plataformas: $platformsStr
- Regras do que evitar: $($persona.avoidRules)
$masterBlock
REGRAS DE QUALIDADE:
1. O campo 'imagePrompt' DEVE ser escrito em INGLES especificando claramente as variaveis de cena (LOCATION, ACTIVITY, CLOTHING, POSE, EXPRESSION, CAMERA, LIGHTING), respeitando o realismo fotografico e identidade definidos na Biblia/Master Identity Prompt, sem contradizer tracos fixos, tatuagens ou acessorios da personagem.
2. O campo 'videoPrompt' DEVE ser escrito em INGLES cinematografico natural descrevendo movimento suave de camera, expressoes naturais, gestos e ambiente, partindo da imagem aprovada como primeiro frame. Se houver fala ('spokenScript'), instrua o modelo de video a sincronizar a fala natural em portugues do Brasil com expressoes autenticas.
3. Legendas ('instagramCaption' e 'shortCaption') e 'spokenScript' devem ser em PORTUGUES DO BRASIL natural, envolvente, com gancho forte nos primeiros segundos e CTA.
"@

                $userPrompt = @"
Gere exatamente $count pautas de conteudo otimizadas para a campanha/tema: "$campaign".
Formatos desejados: $formatsText.
Incluir roteiros de fala (para videos falados): $(if ($includeTalk) { "SIM, priorize falas curtas e naturais de 6 a 12 segundos" } else { "Opcional, foco principal em cenas visuais/lifestyle" }).
Retorne um JSON valido seguindo exatamente o schema fornecido.
"@

                $schema = @{
                    type = "object"
                    properties = @{
                        posts = @{
                            type = "array"
                            items = @{
                                type = "object"
                                properties = @{
                                    title            = @{ type = "string"; description = "Titulo curto e chamativo da pauta" }
                                    format           = @{ type = "string"; enum = @("Reels com Fala", "Reels Lifestyle", "Foto Feed 4:5", "Carrossel", "Stories") }
                                    pillar           = @{ type = "string"; description = "Pilar de conteudo" }
                                    hook             = @{ type = "string"; description = "Gancho dos primeiros 2 segundos ou frase de impacto" }
                                    aspectRatio      = @{ type = "string"; enum = @("4:5", "9:16", "1:1") }
                                    imagePrompt      = @{ type = "string"; description = "Prompt detalhado em ingles para gerar a foto base com consistencia da personagem" }
                                    videoPrompt      = @{ type = "string"; description = "Prompt cinematografico em ingles para animar a foto em video" }
                                    spokenScript     = @{ type = "string"; description = "Fala curta em PT-BR para o video (ou vazio se for apenas visual)" }
                                    instagramCaption = @{ type = "string"; description = "Legenda completa para Instagram com CTA" }
                                    shortCaption     = @{ type = "string"; description = "Legenda curta para TikTok e YouTube Shorts" }
                                    hashtags         = @{ type = "string"; description = "5 a 8 hashtags relevantes" }
                                }
                                required = @("title", "format", "pillar", "hook", "aspectRatio", "imagePrompt", "videoPrompt", "spokenScript", "instagramCaption", "shortCaption", "hashtags")
                            }
                        }
                    }
                    required = @("posts")
                }

                $res = Invoke-GeminiInteraction -ApiKey $apiKey -Body @{
                    model              = $cfg.textModel
                    system_instruction = $sysPrompt
                    input              = $userPrompt
                    response_format    = @{
                        type      = "text"
                        mime_type = "application/json"
                        schema    = $schema
                    }
                    store              = $false
                }

                $texts = Extract-ModelContent $res "text"
                if ($texts.Count -eq 0) { throw "O modelo nao retornou texto estruturado." }
                $parsed = $texts[0].text | ConvertFrom-Json -AsHashtable

                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items = @($postsDb.items)
                $created = @()

                foreach ($p in @($parsed.posts)) {
                    $newPost = @{
                        id               = "post_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 1000 -Maximum 9999)
                        createdAt        = (Get-Date).ToString("o")
                        status           = "pauta"
                        title            = $p.title
                        format           = $p.format
                        pillar           = $p.pillar
                        hook             = $p.hook
                        aspectRatio      = $p.aspectRatio
                        imagePrompt      = $p.imagePrompt
                        videoPrompt      = $p.videoPrompt
                        spokenScript     = $p.spokenScript
                        instagramCaption = $p.instagramCaption
                        shortCaption     = $p.shortCaption
                        hashtags         = $p.hashtags
                        images           = @()
                        approvedImageId  = ""
                        videos           = @()
                    }
                    $created += $newPost
                }

                # Prepend new posts
                $postsDb.items = @($created) + @($items)
                Write-JsonFile $PostsPath $postsDb
                Send-JsonResponse $response 200 @{ ok = $true; created = $created; posts = $postsDb.items }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/posts/import-batch") {
                $body = Read-RequestBodyJson $request
                $rawList = if ($body -is [System.Collections.IList]) { @($body) } elseif ($body.posts) { @($body.posts) } else { @() }
                if ($rawList.Count -eq 0) {
                    Send-JsonResponse $response 400 @{ error = "Nenhuma pauta encontrada no JSON." }
                    continue
                }
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items = @($postsDb.items)
                $created = @()
                foreach ($p in $rawList) {
                    $created += @{
                        id               = "post_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 1000 -Maximum 9999)
                        createdAt        = (Get-Date).ToString("o")
                        status           = "pauta"
                        title            = if ($p.title) { $p.title } else { "Nova Pauta Importada" }
                        format           = if ($p.format) { $p.format } else { "Reels com Fala" }
                        pillar           = if ($p.pillar) { $p.pillar } else { "Lifestyle" }
                        hook             = if ($p.hook) { $p.hook } else { "" }
                        aspectRatio      = if ($p.aspectRatio) { $p.aspectRatio } else { "9:16" }
                        imagePrompt      = if ($p.imagePrompt) { $p.imagePrompt } else { "" }
                        videoPrompt      = if ($p.videoPrompt) { $p.videoPrompt } else { "" }
                        spokenScript     = if ($p.spokenScript) { $p.spokenScript } else { "" }
                        instagramCaption = if ($p.instagramCaption) { $p.instagramCaption } else { "" }
                        shortCaption     = if ($p.shortCaption) { $p.shortCaption } else { "" }
                        hashtags         = if ($p.hashtags) { $p.hashtags } else { "" }
                        images           = @()
                        approvedImageId  = ""
                        videos           = @()
                    }
                }
                $postsDb.items = @($created) + @($items)
                Write-JsonFile $PostsPath $postsDb
                Send-JsonResponse $response 200 @{ ok = $true; created = $created; posts = $postsDb.items }
                continue
            }

            if ($method -eq "POST" -and $path -match "^/api/posts/([^/]+)/upload-media$") {
                $postId = $Matches[1]
                $body = Read-RequestBodyJson $request
                $kind = if ($body.kind -eq "video") { "video" } else { "image" }
                $b64 = $body.data
                $mime = if ($body.mimeType) { $body.mimeType } elseif ($kind -eq "video") { "video/mp4" } else { "image/jpeg" }
                if ([string]::IsNullOrWhiteSpace($b64)) {
                    Send-JsonResponse $response 400 @{ error = "Arquivo vazio" }
                    continue
                }
                if ($b64 -match "^data:([^;]+);base64,(.+)$") {
                    $mime = $Matches[1]
                    $b64 = $Matches[2]
                }
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items = @($postsDb.items)
                $targetIdx = -1
                for ($i = 0; $i -lt $items.Count; $i++) {
                    if ($items[$i].id -eq $postId) { $targetIdx = $i; break }
                }
                if ($targetIdx -lt 0) {
                    Send-JsonResponse $response 404 @{ error = "Post nao encontrado" }
                    continue
                }
                $post = $items[$targetIdx]
                $ext = if ($kind -eq "video") { ".mp4" } else { Get-MimeExtension $mime }
                $prefix = if ($kind -eq "video") { "vid" } else { "img" }
                $folder = if ($kind -eq "video") { "videos" } else { "images" }
                $targetDir = if ($kind -eq "video") { $VideosDir } else { $ImagesDir }
                $mediaId = $prefix + "_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 100 -Maximum 999)
                $fileName = "$mediaId$ext"
                [System.IO.File]::WriteAllBytes((Join-Path $targetDir $fileName), [Convert]::FromBase64String($b64))

                $newMedia = @{
                    id          = $mediaId
                    fileName    = $fileName
                    mimeType    = $mime
                    url         = "/media/$folder/$fileName"
                    model       = "upload-manual"
                    aspectRatio = if ($post.aspectRatio) { $post.aspectRatio } elseif ($kind -eq "video") { "9:16" } else { "4:5" }
                    createdAt   = (Get-Date).ToString("o")
                }
                if ($kind -eq "video") {
                    $newMedia.duration = "manual"
                    $newMedia.resolution = "upload"
                    $post.videos = @($post.videos) + @($newMedia)
                    $post.status = "video"
                } else {
                    $post.images = @($post.images) + @($newMedia)
                    if (-not $post.approvedImageId) { $post.approvedImageId = $mediaId }
                    if ($post.status -eq "pauta") { $post.status = "imagem" }
                }
                $items[$targetIdx] = $post
                $postsDb.items = $items
                Write-JsonFile $PostsPath $postsDb
                Send-JsonResponse $response 200 @{ ok = $true; media = $newMedia; post = $post }
                continue
            }

            if ($method -eq "POST" -and $path -eq "/api/posts") {
                $body = Read-RequestBodyJson $request
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items = @($postsDb.items)

                if ($body.id) {
                    $updated = $false
                    for ($i = 0; $i -lt $items.Count; $i++) {
                        if ($items[$i].id -eq $body.id) {
                            foreach ($k in $body.Keys) { $items[$i][$k] = $body[$k] }
                            $updated = $true
                            break
                        }
                    }
                    if (-not $updated) {
                        Send-JsonResponse $response 404 @{ error = "Post nao encontrado" }
                        continue
                    }
                } else {
                    $newPost = @{
                        id               = "post_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 1000 -Maximum 9999)
                        createdAt        = (Get-Date).ToString("o")
                        status           = if ($body.status) { $body.status } else { "pauta" }
                        title            = if ($body.title) { $body.title } else { "Nova Pauta" }
                        format           = if ($body.format) { $body.format } else { "Reels com Fala" }
                        pillar           = if ($body.pillar) { $body.pillar } else { "Lifestyle" }
                        hook             = if ($body.hook) { $body.hook } else { "" }
                        aspectRatio      = if ($body.aspectRatio) { $body.aspectRatio } else { "9:16" }
                        imagePrompt      = if ($body.imagePrompt) { $body.imagePrompt } else { "" }
                        videoPrompt      = if ($body.videoPrompt) { $body.videoPrompt } else { "" }
                        spokenScript     = if ($body.spokenScript) { $body.spokenScript } else { "" }
                        instagramCaption = if ($body.instagramCaption) { $body.instagramCaption } else { "" }
                        shortCaption     = if ($body.shortCaption) { $body.shortCaption } else { "" }
                        hashtags         = if ($body.hashtags) { $body.hashtags } else { "" }
                        images           = @()
                        approvedImageId  = ""
                        videos           = @()
                    }
                    $items = @($newPost) + @($items)
                }

                $postsDb.items = $items
                Write-JsonFile $PostsPath $postsDb
                Send-JsonResponse $response 200 @{ ok = $true; posts = $items }
                continue
            }

            if ($method -eq "DELETE" -and $path -match "^/api/posts/([^/]+)$") {
                $postId = $Matches[1]
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $kept = @()
                foreach ($item in @($postsDb.items)) {
                    if ($item.id -ne $postId) { $kept += $item }
                }
                $postsDb.items = $kept
                Write-JsonFile $PostsPath $postsDb
                Send-JsonResponse $response 200 @{ ok = $true; posts = $kept }
                continue
            }

            if ($method -eq "POST" -and $path -match "^/api/posts/([^/]+)/generate-image$") {
                $postId  = $Matches[1]
                $body    = Read-RequestBodyJson $request
                $apiKey  = Get-EffectiveApiKey
                $cfg     = Read-JsonFile $ConfigPath (Get-DefaultConfig)
                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items   = @($postsDb.items)

                $targetIdx = -1
                for ($i = 0; $i -lt $items.Count; $i++) {
                    if ($items[$i].id -eq $postId) { $targetIdx = $i; break }
                }
                if ($targetIdx -lt 0) {
                    Send-JsonResponse $response 404 @{ error = "Post nao encontrado" }
                    continue
                }

                $post = $items[$targetIdx]
                $model       = if ($body.model) { $body.model } else { $cfg.imageModel }
                $aspectRatio = if ($body.aspectRatio) { $body.aspectRatio } elseif ($post.aspectRatio) { $post.aspectRatio } else { $cfg.defaultAspect }
                $imageSize   = (if ($body.imageSize) { $body.imageSize } else { "1K" }).ToUpperInvariant()
                $promptText  = if ($body.prompt) { $body.prompt } else { $post.imagePrompt }

                # Build multimodal input with up to 6 reference photos from Character Bible
                $inputParts = @()
                $refs = @($persona.referenceImages)
                $refCount = [Math]::Min($refs.Count, 6)
                for ($r = 0; $r -lt $refCount; $r++) {
                    $refPath = Join-Path $RefsDir $refs[$r].fileName
                    if (Test-Path $refPath) {
                        $b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($refPath))
                        $inputParts += @{
                            type      = "image"
                            data      = $b64
                            mime_type = $refs[$r].mimeType
                        }
                    }
                }

                if ($persona.masterIdentityPrompt -and -not [string]::IsNullOrWhiteSpace($persona.masterIdentityPrompt)) {
                    $fullPrompt = "$($persona.masterIdentityPrompt)`n`n---`nSCENE SPECIFICATION FOR THIS GENERATION:`n$promptText"
                } else {
                    $identityPrefix = if ($refCount -gt 0) {
                        "Use the exact person shown in the reference images above, preserving her exact face, facial features, hair, skin tone, and identity with 100% consistency. "
                    } else {
                        "Subject appearance: $($persona.appearance). "
                    }
                    $fullPrompt = "$identityPrefix$promptText`nPhotography style: $($persona.visualStyle)`nAvoid: $($persona.avoidRules)"
                }
                $inputParts += @{
                    type = "text"
                    text = $fullPrompt
                }

                $res = Invoke-GeminiInteraction -ApiKey $apiKey -Body @{
                    model           = $model
                    input           = $inputParts
                    response_format = @{
                        type         = "image"
                        aspect_ratio = $aspectRatio
                        image_size   = $imageSize
                    }
                    store           = $false
                }

                $imgParts = Extract-ModelContent $res "image"
                if ($imgParts.Count -eq 0) {
                    throw "Nenhuma imagem foi retornada pela API. Tente ajustar o prompt."
                }

                $imgPart = $imgParts[0]
                $mime = if ($imgPart.mime_type) { $imgPart.mime_type } else { "image/png" }
                $ext  = Get-MimeExtension $mime
                $imgId = "img_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 100 -Maximum 999)
                $fileName = "$imgId$ext"
                $fullPath = Join-Path $ImagesDir $fileName
                [System.IO.File]::WriteAllBytes($fullPath, [Convert]::FromBase64String($imgPart.data))

                $newImg = @{
                    id          = $imgId
                    fileName    = $fileName
                    mimeType    = $mime
                    url         = "/media/images/$fileName"
                    model       = $model
                    aspectRatio = $aspectRatio
                    createdAt   = (Get-Date).ToString("o")
                }

                $postImages = @($post.images)
                $postImages += $newImg
                $post.images = $postImages
                if (-not $post.approvedImageId) {
                    $post.approvedImageId = $imgId
                }
                if ($post.status -eq "pauta") {
                    $post.status = "imagem"
                }

                $items[$targetIdx] = $post
                $postsDb.items = $items
                Write-JsonFile $PostsPath $postsDb

                Send-JsonResponse $response 200 @{ ok = $true; image = $newImg; post = $post }
                continue
            }

            if ($method -eq "POST" -and $path -match "^/api/posts/([^/]+)/generate-video$") {
                $postId  = $Matches[1]
                $body    = Read-RequestBodyJson $request
                $apiKey  = Get-EffectiveApiKey
                $cfg     = Read-JsonFile $ConfigPath (Get-DefaultConfig)
                $persona = Read-JsonFile $PersonaPath (Get-DefaultPersona)
                $postsDb = Read-JsonFile $PostsPath @{ items = @() }
                $items   = @($postsDb.items)

                $targetIdx = -1
                for ($i = 0; $i -lt $items.Count; $i++) {
                    if ($items[$i].id -eq $postId) { $targetIdx = $i; break }
                }
                if ($targetIdx -lt 0) {
                    Send-JsonResponse $response 404 @{ error = "Post nao encontrado" }
                    continue
                }

                $post = $items[$targetIdx]
                $model       = if ($body.model) { $body.model } else { $cfg.videoModel }
                $aspectRatio = if ($body.aspectRatio) { $body.aspectRatio } else { $cfg.defaultVideoRatio }
                $duration    = if ($body.duration) { $body.duration } else { $cfg.defaultDuration }
                $resolution  = if ($body.resolution) { $body.resolution } else { $cfg.defaultResolution }
                $videoPrompt = if ($body.videoPrompt) { $body.videoPrompt } else { $post.videoPrompt }
                $spoken      = if ($body.ContainsKey("spokenScript")) { $body.spokenScript } else { $post.spokenScript }
                $imageId     = if ($body.imageId) { $body.imageId } else { $post.approvedImageId }

                $inputParts = @()
                # Attach approved image as first frame if available
                $firstFrameImg = $null
                foreach ($im in @($post.images)) {
                    if ($im.id -eq $imageId) { $firstFrameImg = $im; break }
                }
                if (-not $firstFrameImg -and @($post.images).Count -gt 0) {
                    $firstFrameImg = $post.images[0]
                }

                if ($firstFrameImg) {
                    $fp = Join-Path $ImagesDir $firstFrameImg.fileName
                    if (Test-Path $fp) {
                        $b64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($fp))
                        $inputParts += @{
                            type      = "image"
                            data      = $b64
                            mime_type = $firstFrameImg.mimeType
                        }
                    }
                }

                $dialogueBlock = ""
                if (-not [string]::IsNullOrWhiteSpace($spoken)) {
                    $dialogueBlock = "`nSpoken dialogue (Brazilian Portuguese, natural lip-sync, voice style: $($persona.voiceStyle)): `"$spoken`""
                }

                $fullVideoPrompt = "Animate smoothly starting from the provided first frame, keeping the woman's exact face, outfit, lighting, and environment consistent. $videoPrompt$dialogueBlock"
                $inputParts += @{
                    type = "text"
                    text = $fullVideoPrompt
                }

                $res = Invoke-GeminiInteraction -ApiKey $apiKey -Body @{
                    model           = $model
                    input           = $inputParts
                    response_format = @{
                        type         = "video"
                        aspect_ratio = $aspectRatio
                        duration     = $duration
                        resolution   = $resolution
                    }
                    store           = $false
                }

                $vidParts = Extract-ModelContent $res "video"
                if ($vidParts.Count -eq 0) {
                    throw "Nenhum video foi retornado pela API. Verifique se o modelo gemini-omni-1.2-flash esta habilitado na sua conta."
                }

                $vidPart  = $vidParts[0]
                $vidId    = "vid_" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + "_" + (Get-Random -Minimum 100 -Maximum 999)
                $fileName = "$vidId.mp4"
                $fullPath = Join-Path $VideosDir $fileName
                [System.IO.File]::WriteAllBytes($fullPath, [Convert]::FromBase64String($vidPart.data))

                $newVid = @{
                    id          = $vidId
                    fileName    = $fileName
                    mimeType    = "video/mp4"
                    url         = "/media/videos/$fileName"
                    model       = $model
                    aspectRatio = $aspectRatio
                    duration    = $duration
                    resolution  = $resolution
                    createdAt   = (Get-Date).ToString("o")
                }

                $postVideos = @($post.videos)
                $postVideos += $newVid
                $post.videos = $postVideos
                $post.status = "video"

                $items[$targetIdx] = $post
                $postsDb.items = $items
                Write-JsonFile $PostsPath $postsDb

                Send-JsonResponse $response 200 @{ ok = $true; video = $newVid; post = $post }
                continue
            }

            # --- MEDIA FILES ---
            if ($method -eq "GET" -and $path -match "^/media/(refs|images|videos)/([^/]+)$") {
                $folder = $Matches[1]
                $file   = $Matches[2]
                $safeFile = [System.IO.Path]::GetFileName($file)
                $targetPath = Join-Path (Join-Path $MediaDir $folder) $safeFile
                Send-FileResponse $response $targetPath
                continue
            }

            # --- STATIC PUBLIC FILES ---
            if ($method -eq "GET") {
                $rel = if ($path -eq "/" -or [string]::IsNullOrWhiteSpace($path)) { "index.html" } else { $path.TrimStart("/") }
                $rel = $rel -replace "\.\.", ""
                $targetPath = Join-Path $PublicDir $rel
                Send-FileResponse $response $targetPath
                continue
            }

            Send-JsonResponse $response 404 @{ error = "Rota nao encontrada" }
        } catch {
            Write-Warning "Erro em $method $path : $_"
            try {
                Send-JsonResponse $response 500 @{ error = $_.Exception.Message }
            } catch {}
        }
    }
} finally {
    $listener.Stop()
    $listener.Close()
}
