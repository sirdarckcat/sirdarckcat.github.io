// The whole of the page's start: the controller (app.js) is handed the root element and the view's maker.
import { startApp } from './app.js';
import { createView } from './view.js';

startApp({ root: document.getElementById('app'), createView });
