// The signed-in API. index.js has already checked the Host, Origin, header and session.
export function createApi() {
  return async function api(req, url) {
    return { status: 404, body: { error: 'not_found' } };
  };
}
