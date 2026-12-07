/* How it works: the whole explanation in one page. The fee graph comes from split.js; the starting market cap is
   shown in dollars, live. */
import { $, initPage, liveStart } from './common.js';
import './split.js';

initPage();
liveStart(v => { $('#startLive').textContent = v; });
