/** Stable conversation identity across new-chat URL canonicalization. */

(function () {
  'use strict';

  function getConversationIdentity(locationLike) {
    const hostname = String(locationLike?.hostname || '').replace(/^www\./, '').toLowerCase();
    const pathname = normalizePath(locationLike?.pathname);
    const site = siteName(hostname);
    const conversationId = findConversationId(site, pathname);

    if (conversationId) {
      return {
        site,
        kind: 'conversation',
        id: conversationId,
        key: `${site}:conversation:${conversationId}`,
      };
    }

    return {
      site,
      kind: 'new',
      id: '',
      key: `${site}:new:${newChatScope(site, pathname)}`,
    };
  }

  function shouldResetConversation(previous, next, canonicalizationDeadline = 0, now = Date.now()) {
    if (!previous || !next || previous.key === next.key) return false;
    const isArmedCanonicalization = now <= canonicalizationDeadline
      && previous.site === next.site
      && previous.kind === 'new'
      && next.kind === 'conversation';
    return !isArmedCanonicalization;
  }

  function getCanonicalizationDeadline(identity, now = Date.now(), ttl = 30_000) {
    return identity?.kind === 'new' ? now + ttl : 0;
  }

  function findConversationId(site, pathname) {
    const patterns = {
      chatgpt: /(?:^|\/)c\/([^/]+)(?:\/|$)/,
      claude: /^\/chat\/([^/]+)(?:\/|$)/,
      gemini: /^\/app\/([^/]+)(?:\/|$)/,
    };
    return pathname.match(patterns[site])?.[1] || '';
  }

  function newChatScope(site, pathname) {
    if (site === 'chatgpt') {
      const customGpt = pathname.match(/^\/g\/([^/]+)(?:\/|$)/)?.[1];
      return customGpt ? `g/${customGpt}` : 'default';
    }
    return 'default';
  }

  function siteName(hostname) {
    if (hostname === 'chatgpt.com' || hostname === 'chat.openai.com') return 'chatgpt';
    if (hostname === 'claude.ai') return 'claude';
    if (hostname === 'gemini.google.com') return 'gemini';
    return hostname || 'unknown';
  }

  function normalizePath(pathname) {
    const value = String(pathname || '/').replace(/\/{2,}/g, '/');
    return value.length > 1 ? value.replace(/\/$/, '') : value;
  }

  window.__gptwall_conversations = {
    getConversationIdentity,
    getCanonicalizationDeadline,
    shouldResetConversation,
  };
})();
