export const log = [];
export default class BrokenSource {
	constructor() { log.push('construct'); }
	start() { throw new Error('start failed'); }
	stop() { log.push('stop'); }
}
