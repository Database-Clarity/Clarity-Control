import publisherConfig from '../../../config/publisher.json';
import { translationPublishContract, visibleWorklists } from '@clarity/core';
import { agentGuidance } from './agentGuidance.js';
import {
  aiGrantOf,
  aiRoute,
  currentTeam,
  ARCHIVE_OWNER_GITHUB_ID,
  purgeAiProposals,
} from './ai.js';
import { callback, identity, login, siteOrigins } from './auth.js';
import { managePermissions, history } from './admin.js';
import { compendiumRefresh, importCompendium } from './compendium.js';
import { errorResponse } from './errorResponse.js';
import { exportsRoute } from './exports.js';
import { itemListRoute, refreshItemList } from './generatorRefresh.js';
import { GitHub } from './github.js';
import { glossaryRoute } from './glossary.js';
import { HttpError, json } from './http.js';
import { managedLanguages, partnerProjects, roleOf } from './permissions.js';
import { rollbackUpload, translatorsRoute } from './managers.js';
import { publish, publishKey, publishStatus, publishKick } from './publish.js';
import { publishAck, publishMine } from './publishAccount.js';
import {
  translationPartRows,
  translationPublishEnabled,
  translationReadinessPaths,
  translationRoots,
  wantsTranslationContract,
} from './translationPublish.js';
import { pushLive } from './push.js';
import { sandboxPointersRoute } from './sandboxPointers.js';
import { inactiveMovesRoute } from './inactiveMoves.js';
import { marksRoute, publicDecisions } from './marks.js';
import { aliasGroupsRoute } from './aliasGroups.js';
import { save } from './save.js';
import { noted, purgeSaveNotes, saveSeen } from './saveNotes.js';
import { refuseOldDataVersion } from './dataVersion.js';
import { stageCurrentSave } from './currentSaveStage.js';
import { globalsRoute, isGlobalsPath } from './globalsRoute.js';
import { reports, purgeReports } from './reports.js';
import { batchesRoute, isBatchPath, refuseWhenOff } from './schedule/routes.js';
import { minuteCron, scheduleTick } from './schedule/lifecycle.js';
import { switches } from './schedule/store.js';
import { outputsMinute, outputsRoute, retryOutputs } from './outputs.js';
import { userWorklists } from './worklists.js';
import { personalSnippetsRoute, teamSnippetsRoute } from './snippets.js';
import { localizedSnippetsRoute } from './localizedSnippets.js';
import { userSettings } from './settings.js';
import type { Context, Env } from './types.js';

async function route(request: Request, env: Env, context: Context): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'GET' && path === '/auth/login') return login(request, env);
  if (request.method === 'GET' && path === '/auth/callback') return callback(request, env);
  if (path === '/reports' || path.startsWith('/reports/')) return reports(request, env);
  if (publisherConfig.enabled && path === '/push-live') throw new HttpError(410, 'Use /publish');
  if (!publisherConfig.enabled && ['/publish', '/publish/kick'].includes(path))
    throw new HttpError(503, 'Publisher is not enabled');
  if (request.method === 'GET' && path === '/publish/key') return publishKey(env);
  if (request.method === 'GET' && path === '/marks/decisions') return publicDecisions(env);
  if (isBatchPath(path)) refuseWhenOff();
  const refused = refuseOldDataVersion(request.method, url);
  if (refused) return refused;
  const user = await identity(request, env);
  const github = new GitHub(env);
  if (['GET', 'POST'].includes(request.method) && path === '/alias-groups')
    return aliasGroupsRoute(request, github, user);
  const glossary = /^\/glossary\/([^/]+)$/.exec(path);
  if (glossary && ['GET', 'POST'].includes(request.method))
    return glossaryRoute(request, github, user, glossary[1]);
  if (isBatchPath(path)) return batchesRoute(request, path, github, user);
  if (isGlobalsPath(path)) return globalsRoute(request, github, user);
  if (request.method === 'POST' && path === '/publish') return publish(request, github, user);
  if (request.method === 'GET' && path === '/publish/status')
    return publishStatus(request, github, user);
  if (request.method === 'GET' && path === '/publish/mine') return publishMine(github, user);
  if (request.method === 'POST' && path === '/publish/ack')
    return publishAck(request, github, user);
  if (request.method === 'POST' && path === '/publish/kick')
    return publishKick(request, github, user);
  if (
    (request.method === 'POST' && path === '/compendium/refresh') ||
    (request.method === 'GET' && path === '/compendium/refresh/status')
  ) {
    return compendiumRefresh(request, github, user);
  }
  if (['GET', 'POST'].includes(request.method) && path === '/generator/refresh')
    return itemListRoute(request, github, user);
  if (request.method === 'GET' && path === '/outputs/status') return outputsRoute(github, user);
  if (['GET', 'POST'].includes(request.method) && path === '/compendium/agent-guidance')
    return agentGuidance(request, github, user);
  if (request.method === 'GET' && path === '/me') {
    // Permissions and AI grants come from one read (AI spec section 3).
    const team = await currentTeam(github);
    const { config } = team;
    const projects = partnerProjects(config, user);
    const manages = managedLanguages(config.users[String(user.id)]);
    const role = roleOf(config, user);
    const ready =
      role === 'translator' &&
      publisherConfig.enabled &&
      translationPublishEnabled(env) &&
      wantsTranslationContract(url) &&
      translationRoots(await github.files(translationReadinessPaths, team.head), env.LIVE_BRANCH);
    return json({
      id: user.id,
      login: user.login,
      role,
      schedulePreparation: switches.preparation(),
      ...(github.env.COMPENDIUM_DECISION_WRITES === '1' ? { compendiumDecisions: true } : {}),
      languages: config.users[String(user.id)]?.languages ?? [],
      // AI drafting with the person's own key (AI spec section 3): read at this head.
      ai: aiGrantOf(team, user),
      // The owner's AI drafts and notes go to the proposal archive (S6); nobody else's do.
      ...(user.id === ARCHIVE_OWNER_GITHUB_ID ? { aiArchive: true } : {}),
      ...(manages.length ? { manages } : {}),
      // The shared built-in worklists this account sees (maintainers: all of them).
      worklists: visibleWorklists(config, role),
      ...(projects.length ? { projects } : {}),
      ...(ready
        ? {
            translationPublish: {
              version: translationPublishContract,
              partRows: translationPartRows,
            },
          }
        : {}),
    });
  }
  if (path.startsWith('/ai/')) {
    const handled = aiRoute(request, github, user, path);
    if (handled) return handled;
  }
  if (path === '/exports/projects' || path.startsWith('/exports/projects/')) {
    const handled = exportsRoute(request, path, github, user);
    if (handled) return handled;
  }
  if (request.method === 'POST' && path === '/save') {
    if (url.search) {
      const phase = url.searchParams.get('phase');
      if (phase === 'plan' || phase === 'land') {
        const { saveMultipart } = await import('./saveParts.js');
        // A plan writes nothing, so it is never safe to close.
        if (phase === 'plan') return saveMultipart(request, github, user, phase);
        return noted(request, github, user, context, (sent) =>
          saveMultipart(sent, github, user, phase),
        );
      }
    }
    return noted(request, github, user, context, (sent) => save(sent, github, user));
  }
  if (path === '/save/stage') {
    if (request.method !== 'POST') return stageCurrentSave(request, github, user);
    return noted(request, github, user, context, (sent) => stageCurrentSave(sent, github, user));
  }
  if (request.method === 'POST' && path === '/save/seen') return saveSeen(request, env, user);
  if (request.method === 'POST' && path === '/push-live') return pushLive(request, github, user);
  const worklist = /^\/worklists\/([^/]+)$/.exec(path);
  const personalSnippet = /^\/snippets\/mine\/([^/]+)$/.exec(path);
  const snippetLocale = /^\/snippets\/local\/([^/]+)$/.exec(path);
  if (snippetLocale && ['GET', 'PUT'].includes(request.method))
    return localizedSnippetsRoute(request, github, user, snippetLocale[1]);
  if ((path === '/snippets/mine' || personalSnippet) && ['GET', 'PUT'].includes(request.method))
    return personalSnippetsRoute(request, github, user, personalSnippet?.[1]);
  if (path === '/snippets/team' && ['GET', 'PUT'].includes(request.method))
    return teamSnippetsRoute(request, github, user);
  if (path === '/snippets/team/copy' && request.method === 'POST')
    return teamSnippetsRoute(request, github, user, true);
  if ((path === '/worklists' || worklist) && ['GET', 'PUT', 'DELETE'].includes(request.method)) {
    return userWorklists(request, github, user, worklist?.[1]);
  }
  if (['GET', 'PUT'].includes(request.method) && path === '/settings') {
    return userSettings(request, github, user);
  }
  if (['GET', 'PUT'].includes(request.method) && path === '/permissions') {
    return managePermissions(request, github, user);
  }
  if (['GET', 'PUT'].includes(request.method) && path === '/sandbox-pointers') {
    return sandboxPointersRoute(request, github, user);
  }
  if (['GET', 'PUT'].includes(request.method) && path === '/inactive-moves') {
    return inactiveMovesRoute(request, github, user);
  }
  if (['GET', 'PUT'].includes(request.method) && path === '/marks') {
    return marksRoute(request, github, user);
  }
  const translators = /^\/translators\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if (translators && ['GET', 'POST', 'DELETE'].includes(request.method))
    return translatorsRoute(request, github, user, translators[1]!, translators[2]);
  if (['GET', 'POST'].includes(request.method) && path === '/rollback/upload')
    return rollbackUpload(request, github, user);
  const item = /^\/history\/([^/]+)$/.exec(path);
  if (request.method === 'GET' && item) return history(request, github, user, item[1]);
  throw new HttpError(404, 'Endpoint not found');
}

const worker: {
  fetch(request: Request, env: Env, context: Context): Promise<Response>;
  scheduled(event: { cron?: string; scheduledTime?: number }, env: Env, context: Context): void;
} = {
  // Dispatch by trigger: the per-minute trigger (gate G1, phase P5) only drives scheduled
  // batches, and once an hour looks for app files that did not build; every other trigger runs the
  // hourly purges, the item list check, and the Compendium.
  scheduled(event, env, context) {
    if (event?.cron === minuteCron) {
      const tick = scheduleTick(env);
      context.waitUntil(tick);
      // After that minute's work has settled, so the CPU limit can only cut this off.
      if (new Date(event.scheduledTime ?? Date.now()).getUTCMinutes() === outputsMinute)
        context.waitUntil(Promise.allSettled([tick]).then(() => retryOutputs(env)));
    } else {
      // The same hourly trigger drops proposal archive rows past 180 days (S6).
      const purges = [purgeReports(env), purgeAiProposals(env), purgeSaveNotes(env)];
      for (const purge of purges) context.waitUntil(purge);
      // Then it looks for a new Bungie version. Last, so the CPU limit can only cut this off.
      // The Compendium import starts after it, and waits an hour when the item list just started
      // a run: one invocation's CPU pays for one start.
      context.waitUntil(
        Promise.allSettled(purges)
          .then(() => refreshItemList(env))
          .then((started) => (started ? undefined : importCompendium(env))),
      );
    }
  },
  async fetch(request, env, context) {
    const origin = request.headers.get('Origin');
    const allowed = !origin || [...siteOrigins(env), 'http://localhost:5173'].includes(origin);
    let response: Response;
    try {
      if (!allowed) throw new HttpError(403, 'Origin not allowed');
      if (request.method === 'OPTIONS') {
        response = new Response(null, { status: 204 });
      } else {
        const answer = route(request, env, context);
        // The page may close meanwhile. A write that has arrived still goes on (Cloudflare gives
        // it 30 more seconds). Only a request to an AI provider stops with its page, so that
        // nobody pays for one they cancelled.
        if (request.method !== 'GET' && !new URL(request.url).pathname.startsWith('/ai/relay/'))
          context.waitUntil(answer.catch(() => undefined));
        response = await answer;
      }
    } catch (error) {
      response = errorResponse(error);
    }
    const headers = new Headers(response.headers);
    headers.append('Vary', 'Origin');
    if (origin && allowed) {
      headers.set('Access-Control-Allow-Origin', origin);
      const reportPath = /^\/reports(?:\/|$)/.test(new URL(request.url).pathname);
      headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      headers.set(
        'Access-Control-Allow-Headers',
        reportPath
          ? 'Authorization, Content-Type, If-None-Match, X-Report-Request-Id'
          : 'Authorization, Content-Type',
      );
      // Two hours, the longest Chrome allows: until then, a request needs no preflight of its own.
      // Only a save with a note always does, because its address is its own.
      headers.set('Access-Control-Max-Age', '7200');
      // The editor dates conflict answers by server time (Date), not by the browser clock.
      // Routes may expose their own headers (ETag); keep them.
      const exposed = (headers.get('Access-Control-Expose-Headers') ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name && name.toLowerCase() !== 'date');
      headers.set('Access-Control-Expose-Headers', [...exposed, 'Date'].join(', '));
    }
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(response.body, { status: response.status, headers });
  },
};
export default worker;
