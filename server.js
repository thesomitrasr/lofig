'use strict';

const { createApp } = require('./src/app');
const { getDb } = require('./src/db');

getDb(); // run migrations before accepting traffic

const port = Number(process.env.PORT) || 3000;
createApp().listen(port, () => {
  console.log(`lofig banking API listening on http://localhost:${port}`);
  console.log(`card provider: ${process.env.CARD_PROVIDER || 'mock'}`);
});
