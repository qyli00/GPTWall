import { ExtensionServiceWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

let handler;

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'web_llm_service_worker') return;
  if (!handler) handler = new ExtensionServiceWorkerMLCEngineHandler(port);
  else handler.setPort(port);
  port.onMessage.addListener(handler.onmessage.bind(handler));
});
