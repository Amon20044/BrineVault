export function compareFiles(left:string,right:string,options?:{cache?:string;workspace?:string;hintOnly?:boolean}):Promise<{
  equal:boolean|null;reason:'size'|'content'|'verified'|'hint_only';bytesRead:number;cacheHint?:'likely_equal'|'likely_different'|'unknown'
}>
