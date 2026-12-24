import Link from "next/link";
import { useState } from "react";
import { getAdminWorkspace } from "@/lib/admin-workspaces";
import type { WorkspaceData, MembershipTrend } from "@/lib/admin-workspace-data";
import { FreshnessBar } from "@/components/dashboard/parts";

const extraLinks: Record<string,{href:string;label:string}[]> = {
  members:[{href:"/admin/memberships",label:"Membership status"}],
  content:[{href:"/admin/products",label:"Book catalog"},{href:"/admin/media",label:"Media library"}],
  partners:[{href:"/admin/applications",label:"Application pipeline"},{href:"/providers",label:"Public provider directory"},{href:"/ambassadors",label:"Public ambassador directory"}],
  settings:[{href:"/admin/audit",label:"Audit log"}],
  analytics:[{href:"/admin/insights",label:"Fixer Nation Insights"},{href:"/admin/users",label:"Member records"},{href:"/admin/memberships",label:"Memberships"},{href:"/admin/applications",label:"Application pipeline"},{href:"/admin/campaigns",label:"Campaign reporting"}],
};
const createLinks: Record<string,{href:string;label:string}[]> = {
  crm:[{href:"/admin/contacts/new",label:"Add contact"}],
  content:[{href:"/admin/morning-boost/new",label:"New Morning Boost"},{href:"/admin/blog/new",label:"New Insights post"},{href:"/admin/resources/new",label:"New resource"},{href:"/admin/release-notes/new",label:"New release note"}],
  growth:[{href:"/admin/issue-topics/new",label:"New issue topic"},{href:"/admin/pathways/new",label:"New pathway"},{href:"/admin/challenges/new",label:"New challenge"}],
  marketing:[{href:"/admin/campaigns/new",label:"Create campaign"}],
  community:[{href:"/admin/groups/new",label:"Create group"},{href:"/admin/events/new",label:"Create event"}],
  commerce:[{href:"/admin/products/new",label:"New product"}],
};
const sections: Record<string,string> = {members:"Recent member records",applications:"Application pipeline",crm:"Contact records",content:"Editorial library",growth:"Growth content",marketing:"Campaigns & journeys",community:"Groups & events",questions:"Question queue",partners:"Partner records & territory requests",commerce:"Catalog & subscriptions",media:"Recent media assets",audit:"Administrative activity"};
type Metric={label:string;value:string|number;href:string};
export function AdminWorkspace({data,loadedAt,metrics=[],trend}:{data:WorkspaceData;loadedAt:string;metrics?:Metric[];trend?:MembershipTrend|null}) {
  const [filter,setFilter]=useState("");
  const [type,setType]=useState("all");
  const def=getAdminWorkspace(data.key);
  if(!def) return null;
  const types=[...new Set(data.rows.map(r=>r.type))];
  const visible=data.rows.filter(r=>(type==="all"||r.type===type)&&[r.title,r.type,r.status,r.detail].join(" ").toLowerCase().includes(filter.toLowerCase()));
  const tools=[...def.items,...(extraLinks[data.key]??[])];
  const actions=createLinks[data.key]??[];
  return <div data-v62-admin-panel={data.key} className="w-full">
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-widest text-amber-dark dark:text-amber">Organization management</p><h1 className="font-display text-3xl font-normal text-navy dark:text-white sm:text-4xl">{def.label}</h1><p className="mt-3 max-w-3xl text-sm leading-relaxed text-ink-soft dark:text-slate-300 sm:text-base">{def.description}</p></div><FreshnessBar loadedAt={loadedAt}/>
    </div>
    {metrics.length>0&&<div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{metrics.map(m=><Link key={m.label} href={m.href} className="rounded-xl border border-navy/10 bg-white p-5 no-underline dark:border-slate-700 dark:bg-slate-800"><p className="text-2xl font-extrabold text-navy dark:text-white">{m.value}</p><p className="mt-2 text-xs font-bold text-ink-soft dark:text-slate-300">{m.label}</p></Link>)}</div>}
    {data.key==="analytics"&&<MembershipTrendPanel trend={trend ?? null}/>}
    {sections[data.key]&&<section className="rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-display text-2xl font-normal text-navy dark:text-white">{sections[data.key]}</h2><p className="mt-1 text-xs text-ink-soft dark:text-slate-300">Recent records. Open a management tool for the full list, filters and actions.</p></div><div className="flex flex-wrap gap-2">{actions.map(a=><Link key={a.href} href={a.href} className="rounded-lg bg-amber px-3 py-2 text-xs font-bold text-navy-dark no-underline hover:bg-amber-dark">{a.label}</Link>)}</div></div>
      <div className="mt-5 flex flex-wrap items-center gap-3"><label className="sr-only" htmlFor="workspace-search">Search recent records</label><input id="workspace-search" placeholder="Search recent records" value={filter} onChange={e=>setFilter(e.target.value)} className="min-w-0 flex-1 rounded-lg border-navy/15 bg-cream text-sm"/>{types.length>1&&<select aria-label="Record type" value={type} onChange={e=>setType(e.target.value)} className="rounded-lg border-navy/15 text-sm"><option value="all">All types</option>{types.map(t=><option key={t}>{t}</option>)}</select>}</div>
      {data.error?<p role="alert" className="mt-5 rounded-lg bg-amber/15 p-4 text-sm text-navy dark:text-white">Recent records could not be loaded. Use the management tools below to view the full records.</p>:<div className="mt-4 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm"><thead className="border-b border-navy/10 text-xs uppercase tracking-wide text-ink-soft dark:border-slate-700 dark:text-slate-300"><tr><th scope="col" className="px-3 py-3">Record</th><th scope="col" className="px-3 py-3">Type</th><th scope="col" className="px-3 py-3">Status</th><th scope="col" className="px-3 py-3"><span className="sr-only">Action</span></th></tr></thead><tbody>{visible.map(r=><tr key={r.type+":"+r.id} className="border-b border-navy/10 dark:border-slate-700"><td className="max-w-xs px-3 py-3 font-semibold text-navy dark:text-white">{r.title}{r.detail&&<p className="mt-1 break-words text-xs font-normal text-ink-soft dark:text-slate-300">{r.detail}</p>}</td><td className="px-3 py-3 text-ink-soft dark:text-slate-300">{r.type}</td><td className="px-3 py-3"><span className="inline-block rounded-full bg-cream-panel px-2.5 py-1 text-xs font-semibold text-navy dark:bg-slate-700 dark:text-white">{r.status.replace(/_/g," ")}</span></td><td className="px-3 py-3 text-right"><Link href={r.href} className="whitespace-nowrap rounded-lg border border-navy/15 px-3 py-2 text-xs font-bold text-navy no-underline hover:bg-cream-panel dark:border-slate-600 dark:text-sky-200 dark:hover:bg-slate-700">Open →</Link></td></tr>)}</tbody></table>{visible.length===0&&<p className="py-8 text-center text-sm text-ink-soft dark:text-slate-300">No matching recent records.</p>}</div>}
    </section>}
    <section className="mt-6"><h2 className="mb-4 font-display text-2xl font-normal text-navy dark:text-white">Management tools</h2><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{tools.map(tool=><Link key={tool.href} href={tool.href} className="flex items-center justify-between gap-3 rounded-xl border border-navy/10 bg-white p-5 text-sm font-semibold text-navy no-underline hover:border-amber dark:border-slate-700 dark:bg-slate-800 dark:text-sky-200"><span>{tool.label}</span><span aria-hidden="true">→</span></Link>)}</div></section>
  </div>;
}

export function MembershipTrendPanel({trend}:{trend:MembershipTrend|null}) {
 const maximum=Math.max(1,...(trend??[]).map(p=>p.count));
 return <section aria-labelledby="membership-trend" className="mb-6 rounded-xl border border-navy/10 bg-white p-5 dark:border-slate-700 dark:bg-slate-800 sm:p-6"><h2 id="membership-trend" className="font-display text-2xl font-normal text-navy dark:text-white">Membership growth</h2><p className="mt-1 text-xs text-ink-soft dark:text-slate-300">New membership records by month · current month to date</p>{trend ? <div className="mt-5 grid grid-cols-6 items-end gap-2 sm:gap-4">{trend.map(p=><div key={p.month} className="min-w-0 text-center"><p className="text-xs font-bold text-navy dark:text-white">{p.count}</p><div className="mx-auto mt-1 flex h-28 items-end justify-center rounded-t-lg bg-cream-panel dark:bg-slate-700"><div aria-hidden="true" className="w-full rounded-t-lg bg-forest dark:bg-amber" style={{height:(p.count/maximum*100)+"%"}}/></div><p className="mt-2 truncate text-[10px] text-ink-soft dark:text-slate-300 sm:text-xs">{p.month}</p></div>)}</div>:<p className="mt-4 text-sm text-ink-soft dark:text-slate-300">Membership trend unavailable. <Link href="/admin/memberships" className="underline dark:text-sky-200">Open membership records</Link>.</p>}</section>;
}
