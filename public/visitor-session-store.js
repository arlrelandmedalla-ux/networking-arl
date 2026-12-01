(function initializeVisitorSessionStore(root) {
  const key = 'qr-area-tracker.visitor-session';

  function createVisitorSessionStore(storageProvider = () => root.sessionStorage) {
    return {
      read() {
        const value = storageProvider().getItem(key);
        return value ? JSON.parse(value) : null;
      },
      write(session) {
        storageProvider().setItem(key, JSON.stringify(session));
      },
      clear() {
        storageProvider().removeItem(key);
      }
    };
  }

  const visitorSessionStore = { createVisitorSessionStore };
  if (typeof module === 'object' && module.exports) module.exports = visitorSessionStore;
  else root.VisitorSessionStore = visitorSessionStore;
})(globalThis);
