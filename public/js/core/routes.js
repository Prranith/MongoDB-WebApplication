/* Page-wise URLs for the existing feature-complete CodeLeaf shell. */
(function () {
  const PATHS = {
    home: '/', workspace: '/workspaceide', resources: '/workspaceide', db: '/dbexplorer', history: '/history',
    guide: '/guide', search: '/search', examportal: '/examportal',
    'create-room': '/createRoom', 'create-exam': '/createExam', leaderboard: '/liveLeaderBoard',
    'join-exam': '/joinexam', 'exam-paper': '/exampaper', 'offline-viewer': '/offlineViewer',
    meeting: '/meeting', 'create-meeting': '/createMeet', 'join-meeting': '/joinmeet'
  };

  let showing = false;      // a page is shown because of the address, so the address stays
  function navigate(name, replace) {
    if (showing) return;
    const path = PATHS[name] || name || '/';
    if (window.location.pathname !== path) {
      window.history[replace ? 'replaceState' : 'pushState']({ codeleafRoute: path }, '', path);
    }
  }

  function setPanel(name) {
    if (typeof showView === 'function') showView(name === 'home' ? 'intro' : 'ide');
    if (name !== 'home' && typeof setSidePanel === 'function') setSidePanel(name === 'workspace' ? 'files' : name);
  }

  // Back and Forward between the editor's pages while a call runs in its small window.
  function showInPlace(path) {
    const name = ['home', 'workspace', 'db', 'history', 'guide', 'search'].find((key) => PATHS[key] === path);
    showing = true;
    try {
      if (path.startsWith('/workspaceide/') && typeof openWorkspaceContent === 'function') { openWorkspaceContent(path, { history: false }); return; }
      if (!name) return;
      if (document.body.classList.contains('workspace-content-active') && typeof closeWorkspaceContent === 'function') closeWorkspaceContent({ history: false });
      setPanel(name === 'guide' ? 'snippets' : name);
    } finally { showing = false; }
  }

  // Exam and meeting pages first try to resume the user's room (reload or
  // accidental tab close); otherwise they open their normal start screen.
  async function resumeOr(resume, fallback) {
    try {
      if (resume && await resume()) return;
    } catch (err) {
      console.warn('[CodeLeaf] Resume failed:', err);
    }
    fallback();
  }

  // Zoom-style invite links (/j/<id>). The server tells us whether the ID
  // is an exam or a meeting; sign-in (if needed) happens on the way in.
  function bootInvite(invite) {
    if (invite.kind === 'exam' && window.ExamPortal?.openInvite) return window.ExamPortal.openInvite(invite.roomId);
    if (invite.kind === 'meeting' && window.MeetingRoom?.openInvite) return window.MeetingRoom.openInvite(invite.roomId);
    setPanel('home');
    const note = document.createElement('div');
    note.className = 'exam-resume-toast is-visible';
    note.setAttribute('role', 'status');
    note.textContent = invite.roomId
      ? `Room ${invite.display || invite.roomId} was not found. It may have ended or expired.`
      : 'This invite link is not valid.';
    document.body.appendChild(note);
    setTimeout(() => note.remove(), 6000);
  }

  function bootRoute() {
    if (window.__CODELEAF_INVITE) return bootInvite(window.__CODELEAF_INVITE);
    const route = window.__CODELEAF_ROUTE || { initial: 'home' };
    const examResume = () => window.ExamPortal?.tryResume?.(route.initial);
    const meetingResume = () => window.MeetingRoom?.tryResume?.();
    switch (route.initial) {
      case 'home': return setPanel('home');
      case 'workspace':
        setPanel('workspace');
        if (route.content && typeof openWorkspaceContent === 'function') {
          return openWorkspaceContent(route.content, { history: false });
        }
        return;
      case 'db': return setPanel('db');
      case 'history': return setPanel('history');
      case 'guide': return setPanel('snippets');
      case 'search': return setPanel('search');
      case 'examportal': return resumeOr(examResume, () => window.ExamPortal?.showRoleSelection?.());
      case 'create-room': return resumeOr(examResume, () => window.ExamPortal?.selectRole?.('mentor'));
      case 'create-exam': return resumeOr(examResume, () => { window.ExamPortal?.selectRole?.('mentor'); navigate('create-exam', true); });
      case 'join-exam': return resumeOr(examResume, () => window.ExamPortal?.selectRole?.('student'));
      case 'exam-paper': return resumeOr(examResume, () => { window.ExamPortal?.selectRole?.('student'); navigate('exam-paper', true); });
      case 'offline-viewer':
        window.ExamPortal?.showRoleSelection?.();
        return document.getElementById('file-import-session')?.click();
      case 'leaderboard': return resumeOr(examResume, () => { window.ExamPortal?.showRoleSelection?.(); navigate('leaderboard', true); });
      case 'meeting': return resumeOr(meetingResume, () => window.MeetingRoom?.toggleMeeting?.());
      case 'create-meeting': return resumeOr(meetingResume, () => { window.MeetingRoom?.toggleMeeting?.(); window.MeetingRoom?.showCreateScreen?.(); });
      case 'join-meeting':
        return resumeOr(meetingResume, () => {
          window.MeetingRoom?.toggleMeeting?.();
          window.MeetingRoom?.showJoinScreen?.();
          if (window.__CODELEAF_MEETING_ROOM?.meetingId) {
            const input = document.getElementById('meeting-room-id');
            if (input) input.value = window.CodeLeafRoomIds ? CodeLeafRoomIds.format(window.__CODELEAF_MEETING_ROOM.meetingId) : window.__CODELEAF_MEETING_ROOM.meetingId.toUpperCase();
          }
        });
      default: return setPanel('home');
    }
  }

  function installNavigationHooks() {
    const originalShowView = window.showView;
    if (originalShowView && !originalShowView.__codeleafRouted) {
      const wrapped = function (name) {
        const result = originalShowView.apply(this, arguments);
        if (name === 'intro') navigate('home');
        else if (name === 'ide' && !['db', 'history', 'snippets', 'search'].includes(typeof S !== 'undefined' ? S.sidePanel : '')) navigate('workspace');
        return result;
      };
      wrapped.__codeleafRouted = true;
      window.showView = wrapped;
    }
    const originalPanel = window.setSidePanel;
    if (originalPanel && !originalPanel.__codeleafRouted) {
      const wrapped = function (name) {
        const result = originalPanel.apply(this, arguments);
        const route = name === 'files' ? 'workspace' : name === 'snippets' ? 'guide' : name;
        if (PATHS[route]) navigate(route);
        return result;
      };
      wrapped.__codeleafRouted = true;
      window.setSidePanel = wrapped;
    }
    if (window.ExamPortal && !window.ExamPortal.__codeleafRouted) {
      const originalRole = window.ExamPortal.showRoleSelection;
      const originalSelect = window.ExamPortal.selectRole;
      window.ExamPortal.showRoleSelection = function () { navigate('examportal'); return originalRole.apply(this, arguments); };
      window.ExamPortal.selectRole = function (role) { navigate(role === 'mentor' ? 'create-room' : 'join-exam'); return originalSelect.apply(this, arguments); };
      window.ExamPortal.__codeleafRouted = true;
    }
    if (window.MeetingRoom && !window.MeetingRoom.__codeleafRouted) {
      const originalToggle = window.MeetingRoom.toggleMeeting;
      const originalCreate = window.MeetingRoom.showCreateScreen;
      const originalJoin = window.MeetingRoom.showJoinScreen;
      window.MeetingRoom.toggleMeeting = function () { navigate('meeting'); return originalToggle.apply(this, arguments); };
      window.MeetingRoom.showCreateScreen = function () { navigate('create-meeting'); return originalCreate.apply(this, arguments); };
      window.MeetingRoom.showJoinScreen = function () { navigate('join-meeting'); return originalJoin.apply(this, arguments); };
      window.MeetingRoom.__codeleafRouted = true;
    }
  }

  window.CodeLeafRouter = { navigate, bootRoute };
  window.addEventListener('DOMContentLoaded', () => setTimeout(() => { installNavigationHooks(); bootRoute(); }, 0), { once: true });
  window.addEventListener('popstate', () => {
    // Loading the page again would end a running call and what it shares.
    const followed = window.MeetingRoom?.followAddress?.();
    if (followed === 'behind') showInPlace(window.location.pathname);
    if (followed) return;
    window.location.reload();
  });
})();
