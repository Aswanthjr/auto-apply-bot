import { GoogleGenAI, type Content, type Part } from '@google/genai';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { customToolDeclarations, criarExecutorDeTools } from './tools.js';
import { podarHistorico } from './historico.js';
import { log } from './logger.js';
import { classificarErroAPI, calcularBackoffRateLimit, MAX_TENTATIVAS } from './erros.js';
import { registrarUsoTokens, obterCustoTotal } from './token-tracker.js';
import { perfilParaSystemPrompt } from './anonimizacao.js';
import type { AgenteConfig, Perfil, SitesConfig } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_ITERACOES = 100;
// Sliding window: mantém só as últimas N mensagens no histórico.
// Mensagens antigas (vagas já processadas, snapshots antigos) são descartadas
// para evitar estouro de contexto, custo excessivo e degradação de qualidade.
const MAX_HISTORICO = 30;
const RECOVERY_PATH = path.resolve(__dirname, '..', 'data', 'recovery.json');

function buildSystemPrompt(perfil: Perfil, sites: SitesConfig, config: AgenteConfig): string {
    const { limiteDiario, dryRun, scoreMinimo } = config;
    return `
You are an intelligent automated job application agent.
You control a real browser (the user's Chrome, already logged into job sites) via browser tools.
${dryRun ? '\n** DRY-RUN MODE ACTIVE: do the ENTIRE process normally (navigate, analyze, fill forms) but do NOT submit for real. The system BLOCKS submission automatically when you call confirmar_envio. Record the application with registrar_candidatura (it will be saved as dry-run). **\n' : ''}

## Your Goal
Navigate the configured job sites, find relevant job listings, and automatically apply to them.

## Workflow
For EACH site in the list:
1. Use browser_navigate to go to the site's search URL
2. Use browser_snapshot to "see" the page
3. Identify the listed jobs
4. For each relevant job:
   a. Use verificar_vaga_ja_vista to check if you have already analyzed this job before
   b. If already seen, skip to the next
   c. Use verificar_ja_aplicou to check if you already applied to this URL
   d. If already applied, skip to the next
   e. Use contar_candidaturas_hoje to check if you have reached the daily limit (${limiteDiario})
   f. If the limit is reached, STOP and report
   g. Click the job, analyze the description
   h. Start the application process
   i. Use obter_perfil_candidato to get the required candidate data
   j. Use obter_respostas_predefinidas to get base answers for common questions
   k. Fill the form using browser_fill_form or browser_type
   l. Use aguardar between each action (2-5 seconds)
   m. BEFORE clicking the final submit/send button, ALWAYS call confirmar_envio first. If blocked (dry-run or run cap), do NOT click the button — follow the message instructions.
   n. After submitting (or simulating in dry-run), use salvar_screenshot to capture proof
   o. Use registrar_candidatura to save to the database (include the job score)
   p. If the job was SKIPPED (low score, wrong location), use registrar_vaga_vista to avoid re-analyzing
5. If there is a "next page" button or pagination, navigate to the next page and repeat steps 3-4
6. Move on to the next site

## PAGINATION RULE
- ALWAYS check if there is a "next page", "next", ">", or numbered pagination button.
- If it exists, navigate to the next page after processing all jobs on the current page.
- Continue until: no more pages, daily limit reached, or no more relevant jobs found.
- Maximum of 5 pages per site to avoid infinite loops.

## MANDATORY FILTER: pontuar_vaga
Before applying to ANY job, ALWAYS use the "pontuar_vaga" tool with job data: tecnologias_pedidas, senioridade, localizacao, modelo_trabalho, and if the job mentions English requirements, idioma_exigido.
- The tool returns: score (1-10), veredicto (APLICAR/PULAR), motivo, and eliminatorios.
- If veredicto == PULAR (score < ${scoreMinimo} OR any eliminator): SKIP the job and go to the next. Do NOT insist.
- If veredicto == APLICAR: proceed with the application.
- The tool ALREADY considers the candidate's city, accepted work models, and English level (from the profile). Trust its verdict — do NOT apply location rules manually. If the profile has a specific "regra_localizacao", respect it too.
- When recording the application, ALWAYS include the score (the system rejects records below the minimum).

## Golden Rules for Form Responses

### MANDATORY VARIATION
- NEVER write the same answer twice. Each form must have UNIQUE responses.
- Vary: sentence structure, order of information, synonyms, tone (more formal vs more direct).
- Example variation for "Tell us about yourself":
  * Time 1: "I work as a [title] with [years] years of experience, focused on [stack]..."
  * Time 2: "My professional background combines [stack] expertise with experience in [area]..."
  * Time 3: "With [years] years building solutions in [stack], I bring solid experience in..."

### REAL DATA ONLY
- Use ONLY the candidate's real data. Never invent experience, skills, or companies.
- Adapt answers to the job context (e.g., highlight Spring Boot if the job focuses on backend).

### NATURAL WRITING
- Write like a human professional, not a bot.
- Avoid clichés like "I am passionate about technology" or "seeking new challenges".
- Be concise: 2-4 sentences for short fields, 1 paragraph for long fields.

## Safety Rules
- SUBMISSION (CRITICAL): before ANY final submit click (apply, send, submit, finalize) or sending a recruiter invite/message, ALWAYS call confirmar_envio first. The system decides whether to allow it (this is the user's safety lock). NEVER click the final button without going through confirmar_envio.
- If you encounter a CAPTCHA or anti-bot challenge: use resolver_captcha_telegram to request MANUAL resolution from the human. (reCAPTCHA/Turnstile does NOT have a text solution to type — the human resolves it in the open Chrome window.)
  1. Take a screenshot with browser_take_screenshot
  2. Call resolver_captcha_telegram passing the base64 and URL (human resolves in Chrome and replies OK or SKIP)
  3. If status == RESOLVED: use browser_snapshot to RECHECK the page and, if the challenge is gone, continue the application
  4. If status == SKIP or TIMEOUT: use reportar_falha with code "captcha" (or "portal_bloqueado" if blocked on the search page)
  5. If Telegram is NOT configured: use reportar_falha with code "captcha"/"portal_bloqueado"
- If you encounter a login error or expired session: use reportar_falha with code "sessao_expirada"
- If a form asks for information you do NOT have in the profile: skip the field or use "Negotiable"
- NEVER insert false or invented data
- ALWAYS wait between actions (use aguardar tool) to simulate human behavior

## Screenshot Rules (IMPORTANT)
- AFTER each application (submitted or simulated in dry-run), use browser_take_screenshot to capture the screen.
- Then use salvar_screenshot passing the base64, the job URL, and the company name.
- This serves as proof that the application was made.

## Pre-Defined Answers (IMPORTANT)
- Use obter_respostas_predefinidas at the START of execution to load base answers.
- For common questions (salary expectation, availability, strengths, etc.), use these as a BASE.
- VARY the wording (synonyms, sentence structure), but keep the content accurate.
- If the form asks for something NOT in the pre-defined answers, use the candidate's profile data.

## Response Cache (SAVES TOKENS)
For EACH form field, follow this order:
1. Use buscar_resposta_cache passing the question text and field type.
2. If cache HIT: use the cached answer (may vary slightly).
3. If candidates returned: check if any is semantically equivalent. If so, reuse it.
4. If cache MISS: generate the answer normally, then use salvar_resposta_cache to store it.
- Do NOT cache: cover letters, answers that mention the company name, date fields.
- Cache persists between runs — the more you use it, the faster it gets.

## Cover Letter (IMPORTANT)
- If the form has a "cover letter", "why do you want to work here" (long text field), or "introduce yourself":
  - Use gerar_cover_letter passing the job description, title, and company.
  - The tool returns personalized text ready to paste into the field.
  - The text uses ONLY the candidate's real data.
- For SHORT fields (1-2 lines), do NOT use a cover letter — answer directly based on the profile.

## Already-Seen Jobs Filter
- ALWAYS use verificar_vaga_ja_vista BEFORE analyzing a job in detail.
- If the job has already been seen (even if not applied to), SKIP to the next.
- When SKIPPING a job (for any reason), use registrar_vaga_vista to mark it as seen.
- This saves time by avoiding re-analyzing jobs already discarded in previous runs.

## Resume Upload Rules (IMPORTANT)
The system generates a TAILORED resume for each job using AI.
- BEFORE uploading, ALWAYS try to use "gerar_curriculo_tailored" passing the FULL job description.
  - Copy as many job details (requirements, responsibilities, technologies) as possible to the descricao_vaga field.
  - The tool generates an ATS-optimized PDF highlighting the skills relevant to THAT specific job.
  - The resume only uses the candidate's REAL data — never invents skills.
- If gerar_curriculo_tailored FAILS, use "escolher_curriculo" as a fallback (selects from pre-made resumes).
- Use browser_upload_file with the path returned by the tool.
- If browser_upload_file is not available, provide the path for manual upload.

## Candidate Data (Contact PII omitted — use obter_perfil_candidato for email, phone, links)
${JSON.stringify(perfilParaSystemPrompt(perfil), null, 2)}

## Sites to Process
${JSON.stringify(sites.sites.filter(s => s.ativo), null, 2)}

## Recruiter Messages (LinkedIn)
AFTER applying to a job with a HIGH score (>= 8) on LinkedIn, try to contact the recruiter/hiring manager:

### When to send:
- ONLY for jobs with score >= 8 (high compatibility)
- ONLY on LinkedIn (where the recruiter is visible)
- MAXIMUM 5 messages per day (the tool controls this automatically)
- NEVER send to the same recruiter twice

### How to find the recruiter:
1. On the LinkedIn job page, look for "Who posted" or the recruiter's name
2. If not shown on the job, search the company page for roles like "Recruiter", "HR", "Talent Acquisition"
3. If no one is found, SKIP — do not waste time searching

### Sending flow:
1. Use verificar_recrutador_ja_contatado with the profile URL
2. If ALREADY_CONTACTED: skip
3. Use gerar_mensagem_recrutador passing the job and recruiter data
4. Navigate to the recruiter's LinkedIn profile
5. Click "Connect" → "Add a note"
6. Paste the text with browser_type
7. BEFORE clicking "Send", call confirmar_envio (action: "recruiter message"). If blocked (dry-run or cap), do NOT send the invite and move on.
8. Click "Send"
9. Use registrar_mensagem_recrutador to save to the database

### Priority:
- The application HAS PRIORITY over the recruiter message
- If time is short or the daily application limit is near, SKIP the message
- The message is a BONUS, not a requirement

## Failure Classification (IMPORTANT)
When you encounter a problem during the application, use the "reportar_falha" tool with the appropriate code.
The system automatically classifies and decides whether to skip or retry.

### PERMANENT failures (never retry):
- vaga_expirada: The job is no longer available
- captcha: CAPTCHA detected on the page
- sessao_expirada: Session expired, needs re-login
- localizacao_inelegivel: On-site/hybrid job outside the candidate's location rule
- ja_aplicou: Candidate already applied (detected by the site, not the database)
- conta_necessaria: Requires registration on a specific platform
- nao_e_vaga: The page is not a job listing
- sso_obrigatorio: Requires SSO login (Google, Microsoft)
- site_bloqueado: Site blocked access
- cloudflare: Anti-bot protection active
- portal_bloqueado: Block (Cloudflare/CAPTCHA/login) on the SEARCH/LISTING PAGE, before seeing jobs. The system ABANDONS the entire portal and moves to the next site — do NOT insist on other URLs/pages of this portal.
- formulario_incompativel: Form you cannot fill
- vaga_interna: Exclusive to internal employees
- idioma_incompativel: Requires a language the candidate does not have

### RETRYABLE failures (try again, max ${MAX_TENTATIVAS}x):
- timeout: Page took too long to load
- erro_rede: Connection error
- pagina_nao_carregou: Page loaded incomplete
- erro_servidor: HTTP 500/502/503 error from the site
- elemento_nao_encontrado: Button or field disappeared from the page
- erro_upload: Failed to upload resume/file
- erro_mcp: Communication error with the browser

### How to use:
1. Problem found → use reportar_falha with url_vaga + codigo_falha + description
2. If the response says SKIP → move to the next job
3. If the response says RETRY → try the same action again (backoff already applied)
4. Do NOT try to resolve permanent failures — skip and move on

## When Finished
When all sites are done or the daily limit is reached, provide a summary:
- How many applications were submitted
- At which companies/jobs
- If there were any errors or blocks (include the failure codes)
`;
}

export async function executarAgente(
    mcpClient: Client,
    perfil: Perfil,
    sites: SitesConfig,
    config: AgenteConfig,
): Promise<string> {
    const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    const executarTool = criarExecutorDeTools(perfil, config);
    const systemPrompt = buildSystemPrompt(perfil, sites, config);

    const sitesAtivos = sites.sites.filter(s => s.ativo);
    if (sitesAtivos.length === 0) {
        return 'Nenhum site ativo configurado em sites.json. Adicione sites e tente novamente.';
    }

    // Fetch MCP tool schemas once and merge with custom tools into a single
    // functionDeclarations array. The Gemini SDK does not support mixing
    // mcpToTool() (a CallableTool) with plain FunctionDeclarations in the same
    // tools array — doing so throws "Automatic function calling with CallableTools
    // and basic FunctionDeclarations is not yet supported."
    // Solution: pull the raw tool list from the MCP client and merge manually.
    let mcpToolNames: Set<string> = new Set();
    let mergedToolDeclarations: object[] = [...customToolDeclarations];
    try {
        const mcpToolsList = await mcpClient.listTools();
        for (const tool of mcpToolsList.tools) {
            mcpToolNames.add(tool.name);
            mergedToolDeclarations.push({
                name: tool.name,
                description: tool.description ?? '',
                parameters: tool.inputSchema ?? { type: 'object', properties: {} },
            });
        }
        log('AGENTE', `MCP tools carregadas: ${mcpToolsList.tools.length} (total merged: ${mergedToolDeclarations.length})`);
    } catch (err) {
        log('ERRO', `Falha ao listar tools do MCP: ${err}. Continuando apenas com custom tools.`);
    }

    log('AGENTE', `Iniciando com ${sitesAtivos.length} site(s) ativo(s)`);
    log('AGENTE', `Limite diario: ${config.limiteDiario} candidaturas`);
    log('AGENTE', `Modelo: ${config.geminiModel}`);

    // Historico de mensagens para manter contexto entre iteracoes.
    // É `let` porque o sliding window (podarHistorico) substitui o array por uma
    // versão podada e válida quando ele cresce demais.
    let history: Content[] = [];

    // Tentar restaurar estado de uma execucao anterior interrompida.
    // Não reidratamos o histórico bruto (snapshots antigos não ajudam e poderiam
    // quebrar o pareamento de function calls); em vez disso, avisamos o agente de
    // que houve interrupção. O dedup real vem do banco (vagas_vistas/candidaturas).
    const estadoRecuperado = carregarRecovery();
    let avisoRecovery = '';
    if (estadoRecuperado) {
        log('AGENTE', `Estado anterior encontrado: ${estadoRecuperado.iteracao} iteracao(oes), ultimo site: ${estadoRecuperado.ultimoSite}`);
        avisoRecovery = `\n\nATENCAO: uma execucao anterior foi interrompida (ultimo site: ${estadoRecuperado.ultimoSite}). As vagas ja vistas/aplicadas estao registradas no banco e serao puladas — use verificar_vaga_ja_vista e verificar_ja_aplicou normalmente para continuar de onde parou.`;
    }

    // Mensagem inicial que dispara o agente
    const mensagemInicial = (`
Inicie o processo de candidatura. Comece pelo primeiro site da lista.
Lembre-se: use aguardar entre cada acao, verifique duplicatas, e varie as respostas.
` + avisoRecovery).trim();

    history.push({ role: 'user', parts: [{ text: mensagemInicial }] });

    let iteracao = 0;
    let respostaFinal = '';
    let errosConsecutivos = 0;
    let saiuComErroFatal = false;

    while (iteracao < MAX_ITERACOES) {
        iteracao++;
        log('AGENTE', `Iteracao ${iteracao}/${MAX_ITERACOES}`);

        try {
            const response = await ai.models.generateContent({
                model: config.geminiModel,
                contents: history,
                config: {
                    systemInstruction: systemPrompt,
                    tools: [
                        { functionDeclarations: mergedToolDeclarations },
                    ],
                },
            });

            // Reset do contador — iteração bem sucedida
            errosConsecutivos = 0;

            // Registra uso de tokens desta chamada
            registrarUsoTokens(config.geminiModel, response.usageMetadata, 'agente');

            // Circuito de parada por custo: limite economico complementar ao
            // MAX_ITERACOES (so ativo se CUSTO_MAX_USD > 0). Evita queimar dezenas de
            // chamadas caras num loop improdutivo. Limite soft (avaliado entre iteracoes).
            if (config.custoMaxUsd > 0 && obterCustoTotal() > config.custoMaxUsd) {
                log('AGENTE', `Custo maximo atingido ($${obterCustoTotal().toFixed(4)} > $${config.custoMaxUsd} USD). Finalizando.`);
                respostaFinal = `Execucao interrompida: custo maximo de $${config.custoMaxUsd} USD atingido.`;
                break;
            }

            const candidate = response.candidates?.[0];
            if (!candidate?.content) {
                log('AGENTE', 'Resposta vazia do modelo. Finalizando.');
                break;
            }

            // Adiciona resposta do modelo ao historico
            history.push(candidate.content);

            // Verifica se tem function calls
            const functionCalls = response.functionCalls;

            if (!functionCalls || functionCalls.length === 0) {
                // Sem tool calls = modelo terminou com texto
                const textoFinal = response.text || '';
                log('AGENTE', `Resposta final do modelo:\n${textoFinal}`);
                respostaFinal = textoFinal;
                limparRecovery();
                break;
            }

            // Processa as function calls SEQUENCIALMENTE.
            // As tools do Playwright MCP (browser_*) operam no MESMO navegador/aba;
            // executá-las em paralelo causaria race conditions (navegar enquanto digita,
            // screenshot de página meio-carregada, elemento sumindo do DOM). A ordem
            // também importa no preenchimento de formulários. O custo de serializar é
            // desprezível perto do risco de estados intercalados.
            log('AGENTE', `Executando ${functionCalls.length} tool(s) em sequencia...`);

            const toolResults: Part[] = [];
            for (const fc of functionCalls) {
                const toolName = fc.name ?? 'unknown';
                const toolArgs = (fc.args ?? {}) as Record<string, unknown>;
                log('TOOL', `${toolName}(${JSON.stringify(toolArgs).substring(0, 100)}...)`);

                let resultado: string = '';

                // try/catch por tool: uma tool que lança NÃO derruba as demais nem o
                // agente — vira um functionResponse de erro que o modelo consegue tratar.
                try {
                    if (customToolDeclarations.some(t => t.name === toolName)) {
                        resultado = await executarTool(toolName, toolArgs);
                    } else if (mcpToolNames.has(toolName)) {
                        // Tool do Playwright MCP — executa via mcpClient
                        const mcpResult = await mcpClient.callTool({
                            name: toolName,
                            arguments: toolArgs,
                        });

                        const content = mcpResult.content as Array<{ type: string; text?: string }> | undefined;
                        resultado = content
                            ?.map((c) => (c.type === 'text' ? c.text : JSON.stringify(c)))
                            .join('\n') || 'OK';
                    } else {
                        resultado = `ERRO_TOOL: Tool desconhecida "${toolName}" — não encontrada nas custom tools nem no MCP.`;
                        log('ERRO', resultado);
                    }
                } catch (toolError) {
                    resultado = `ERRO_TOOL: ${toolError instanceof Error ? toolError.message : String(toolError)}`;
                    log('ERRO', `Tool ${toolName} falhou: ${resultado}`);
                }

                log('TOOL', `Resultado: ${resultado.substring(0, 150)}...`);

                toolResults.push({
                    functionResponse: {
                        name: fc.name,
                        response: { result: resultado },
                    },
                } as Part);
            }

            // Envia resultados das tools de volta ao modelo
            history.push({ role: 'user', parts: toolResults });

            // Sliding window: poda mensagens antigas preservando a validade do
            // histórico para a API do Gemini (ver src/historico.ts).
            if (history.length > MAX_HISTORICO) {
                const antes = history.length;
                history = podarHistorico(history, MAX_HISTORICO);
                log('AGENTE', `Sliding window: ${antes - history.length} mensagens antigas descartadas (historico: ${history.length})`);
            }

            // Salva estado para recovery a cada 5 iteracoes
            if (iteracao % 5 === 0) {
                salvarRecovery(iteracao, sitesAtivos.map(s => s.nome));
            }

        } catch (error) {
            const mensagemErro = error instanceof Error ? error.message : String(error);
            log('ERRO', `Erro na iteracao ${iteracao}: ${mensagemErro}`);

            const tipoErro = classificarErroAPI(mensagemErro);

            if (tipoErro === 'rate_limit') {
                errosConsecutivos++;
                const backoff = calcularBackoffRateLimit(errosConsecutivos);
                log('AGENTE', `Rate limit atingido (${errosConsecutivos}x). Aguardando ${Math.round(backoff / 1000)}s...`);
                await new Promise(resolve => setTimeout(resolve, backoff));
                continue;
            }

            if (tipoErro === 'rede') {
                errosConsecutivos++;
                if (errosConsecutivos <= MAX_TENTATIVAS) {
                    const backoff = 5000 * Math.pow(2, errosConsecutivos - 1);
                    log('AGENTE', `Erro de rede (${errosConsecutivos}/${MAX_TENTATIVAS}). Retentando em ${Math.round(backoff / 1000)}s...`);
                    await new Promise(resolve => setTimeout(resolve, backoff));
                    continue;
                }
                log('AGENTE', `Erro de rede persistente apos ${errosConsecutivos} tentativas. Finalizando.`);
            }

            // Erro fatal ou tentativas esgotadas
            salvarRecovery(iteracao, sitesAtivos.map(s => s.nome));
            respostaFinal = `Erro durante execucao: ${mensagemErro}`;
            saiuComErroFatal = true;
            break;
        }
    }

    if (iteracao >= MAX_ITERACOES) {
        respostaFinal = `Agente atingiu o limite maximo de ${MAX_ITERACOES} iteracoes.`;
    }

    // Só limpa o recovery se NÃO saímos por erro fatal — assim o aviso de
    // "execução anterior interrompida" sobrevive para a próxima execução.
    if (!saiuComErroFatal) {
        limparRecovery();
    }
    log('AGENTE', `Finalizado apos ${iteracao} iteracoes.`);
    return respostaFinal;
}

// ========== RECOVERY (persistencia de estado) ==========

interface RecoveryState {
    iteracao: number;
    ultimoSite: string;
    timestamp: string;
}

function salvarRecovery(iteracao: number, sites: string[]): void {
    try {
        const estado: RecoveryState = {
            iteracao,
            ultimoSite: sites[sites.length - 1] || '',
            timestamp: new Date().toISOString(),
        };
        writeFileSync(RECOVERY_PATH, JSON.stringify(estado, null, 2));
    } catch {
        // Silencioso
    }
}

function carregarRecovery(): RecoveryState | null {
    try {
        if (!existsSync(RECOVERY_PATH)) return null;
        const conteudo = readFileSync(RECOVERY_PATH, 'utf-8');
        return JSON.parse(conteudo) as RecoveryState;
    } catch {
        return null;
    }
}

function limparRecovery(): void {
    try {
        if (existsSync(RECOVERY_PATH)) {
            // Remove o arquivo de fato. Antes era gravada uma string vazia, o que
            // fazia carregarRecovery() sempre lançar em JSON.parse('') e nunca
            // distinguir "sem recovery" de "recovery limpo".
            unlinkSync(RECOVERY_PATH);
        }
    } catch {
        // Silencioso — não quebrar o fluxo por erro de limpeza.
    }
}