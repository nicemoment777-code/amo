export function automaticCandidates(items,preferences,attempted){
 return items.filter(item=>!item.confirmed&&!item.reserved&&item.hasLabel&&item.skus.length&&item.createdAt*1000>=preferences.from&&!attempted.has(String(item.id)));
}
export function automaticJobAllowed(job,preferences){return !job.automatic||preferences.enabled&&job.autoGeneration===preferences.generation;}
export function resumableAutoJobs(jobs,preferences){return jobs.filter(job=>job.automatic&&['preparing','ready'].includes(job.status)&&automaticJobAllowed(job,preferences));}
