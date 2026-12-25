/** An error whose message may be shown to the client. */
module.exports = (status, message) => Object.assign(new Error(message), { status });
