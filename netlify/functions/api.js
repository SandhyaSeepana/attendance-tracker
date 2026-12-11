const { initDb } = require('../../db');
const { handleApiRequest } = require('../../api');

let initPromise = null;

function ensureInit() {
  if (!initPromise) {
    initPromise = initDb();
  }
  return initPromise;
}

exports.handler = async (event) => {
  try {
    await ensureInit();

    const pathname = (event.path || '/')
      .replace(/^\/\.netlify\/functions\/api/, '/api')
      .replace(/^\/api\/health$/, '/health');

    let body = {};
    if (event.body) {
      try {
        body = JSON.parse(event.body);
      } catch {
        return {
          statusCode: 400,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ error: 'Invalid JSON body' }),
        };
      }
    }

    const result = await handleApiRequest({
      method: event.httpMethod,
      pathname,
      query: event.queryStringParameters || {},
      body,
    });

    return {
      statusCode: result.statusCode,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(result.data),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: err.message || 'Internal server error' }),
    };
  }
};
