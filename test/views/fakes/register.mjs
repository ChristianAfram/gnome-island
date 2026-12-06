// Fake shell for the VIEWS tests: maps gi:// and cairo imports onto small recording fakes.
import {register} from 'node:module';
register('./hooks.mjs', import.meta.url);
