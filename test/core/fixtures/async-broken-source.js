export const log = [];
export default class AsyncBrokenSource {
	async start() { throw new Error('async start failed'); }
	stop() { log.push('stop'); }
}
