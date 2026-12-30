// www.sentiacoach.com → https://sentiacoach.com (same path and query), permanent, like GitHub Pages did.
const worker = {
  fetch(request) {
    const url = new URL(request.url);
    url.protocol = "https:";
    url.hostname = "sentiacoach.com";
    url.port = "";
    return new Response(null, { status: 301, headers: { Location: url.toString() } });
  },
};

export default worker;
