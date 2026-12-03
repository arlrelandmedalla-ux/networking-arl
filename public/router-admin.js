function openRouterAdminWindow(ipAddress, openWindow = (url, target, features) => window.open(url, target, features)) {
  const popup = openWindow(`http://${ipAddress}/`, '_blank', 'popup,width=1280,height=850');
  if (!popup) return false;
  popup.opener = null;
  return true;
}

const routerAdmin = { openRouterAdminWindow };
if (typeof module !== 'undefined' && module.exports) module.exports = routerAdmin;
else window.RouterAdmin = routerAdmin;
