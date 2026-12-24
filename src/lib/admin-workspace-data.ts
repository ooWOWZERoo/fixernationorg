import { db } from "@/lib/db";
import type { AdminWorkspaceDefinition } from "@/lib/admin-workspaces";

export type WorkspaceRow = { id: string; title: string; type: string; status: string; href: string; detail?: string };
export type WorkspaceData = { key: string; rows: WorkspaceRow[]; error: boolean };
const order = { updatedAt: "desc" as const };
const created = { createdAt: "desc" as const };
const take = 8;
const row = (id: string, title: string, type: string, status: string, href: string, detail?: string): WorkspaceRow => ({id,title,type,status,href,...(detail?{detail}:{})});
const published = (date: Date | null) => date ? "Published" : "Draft";
const active = (on:boolean) => on ? "Active" : "Inactive";

/** Server-only, bounded recent-record summaries. Mutating operations still use their existing routes. */
export async function loadAdminWorkspace(workspace: AdminWorkspaceDefinition): Promise<WorkspaceData> {
  const key=workspace.key;
  try {
    let rows: WorkspaceRow[] = [];
    switch(key) {
      case "members": {
        const users=await db.user.findMany({take,orderBy:created,select:{id:true,name:true,email:true,role:true,adminRole:true}});
        rows=users.map(u=>row(u.id,u.name||u.email,"Member / user",u.role,"/admin/users",u.adminRole==="NONE"?u.email:u.adminRole)); break;
      }
      case "applications": {
        const list=await db.userApplication.findMany({take,orderBy:created,select:{id:true,name:true,email:true,type:true,status:true}});
        rows=list.map(a=>row(a.id,a.name||a.email,a.type,a.status,"/admin/applications/"+a.id));break;
      }
      case "crm": {
        const list=await db.contact.findMany({take,orderBy:order,select:{id:true,firstName:true,lastName:true,email:true,source:true}});
        rows=list.map(c=>row(c.id,[c.firstName,c.lastName].filter(Boolean).join(" ")||c.email,"Contact",c.source||"Contact","/admin/contacts/"+c.id,c.email));break;
      }
      case "content": {
        const [blogs,boosts,resources,notes]=await Promise.all([
          db.blogPost.findMany({take,orderBy:order,select:{id:true,title:true,publishedAt:true}}),
          db.morningBoost.findMany({take,orderBy:order,select:{id:true,title:true,publishedAt:true}}),
          db.resource.findMany({take,orderBy:order,select:{id:true,title:true,publishedAt:true}}),
          db.releaseNote.findMany({take,orderBy:order,select:{id:true,title:true,publishedAt:true}}),
        ]);
        rows=[...boosts.map(b=>row(b.id,b.title,"Morning Boost",published(b.publishedAt),"/admin/morning-boost/"+b.id)),...blogs.map(b=>row(b.id,b.title,"Blog",published(b.publishedAt),"/admin/blog/"+b.id)),...resources.map(b=>row(b.id,b.title,"Resource",published(b.publishedAt),"/admin/resources/"+b.id)),...notes.map(b=>row(b.id,b.title,"Release note",published(b.publishedAt),"/admin/release-notes/"+b.id))];break;
      }
      case "growth": {
        const [issues,focus,pathways,challenges]=await Promise.all([
          db.issueTopic.findMany({take,orderBy:order,select:{id:true,title:true,active:true}}),
          db.focusArea.findMany({take,orderBy:order,select:{id:true,name:true,active:true}}),
          db.growthPathway.findMany({take,orderBy:order,select:{id:true,title:true,active:true}}),
          db.challenge.findMany({take,orderBy:order,select:{id:true,title:true,active:true}}),
        ]);
        rows=[...issues.map(b=>row(b.id,b.title,"Issue topic",active(b.active),"/admin/issue-topics/"+b.id)),...focus.map(b=>row(b.id,b.name,"Focus area",active(b.active),"/admin/focus-areas")),...pathways.map(b=>row(b.id,b.title,"Pathway",active(b.active),"/admin/pathways/"+b.id)),...challenges.map(b=>row(b.id,b.title,"Challenge",active(b.active),"/admin/challenges/"+b.id))];break;
      }
      case "marketing": {
        const [campaigns,journeys]=await Promise.all([
          db.campaign.findMany({take,orderBy:order,select:{id:true,name:true,status:true,channelType:true}}),
          db.automationJourney.findMany({take,orderBy:order,select:{id:true,name:true,trigger:true,active:true}}),
        ]);
        rows=[...campaigns.map(c=>row(c.id,c.name,"Campaign · "+c.channelType,c.status,"/admin/campaigns/"+c.id)),...journeys.map(c=>row(c.id,c.name,"Automation",active(c.active),"/admin/automations/"+c.id,c.trigger))];break;
      }
      case "community": {
        const [groups,events]=await Promise.all([
          db.socialGroup.findMany({take,orderBy:order,select:{id:true,name:true,visibility:true}}),
          db.event.findMany({take,orderBy:order,select:{id:true,title:true,publishedAt:true}}),
        ]);
        rows=[...groups.map(g=>row(g.id,g.name,"Group",g.visibility,"/admin/groups/"+g.id)),...events.map(e=>row(e.id,e.title,"Event",published(e.publishedAt),"/admin/events/"+e.id))];break;
      }
      case "questions": {
        const items=await db.fixerQuestion.findMany({take,orderBy:created,select:{id:true,name:true,subject:true,status:true}});
        rows=items.map(q=>row(q.id,q.subject||"Question from "+q.name,"Ask The Fixer",q.status,"/admin/questions",q.name));break;
      }
      case "partners": {
        const [affiliates,requests]=await Promise.all([
          db.affiliateAssignment.findMany({take,orderBy:order,select:{id:true,affiliateType:true,status:true,user:{select:{name:true,email:true}}}}),
          db.territoryRequest.findMany({take,orderBy:order,select:{id:true,requestedState:true,requestedCounty:true,status:true}}),
        ]);
        rows=[...affiliates.map(a=>row(a.id,a.user?.name||a.user?.email||"Affiliate",a.affiliateType,a.status,"/admin/affiliates/"+a.id)),...requests.map(a=>row(a.id,a.requestedCounty+", "+a.requestedState,"Territory request",a.status,"/admin/territory-requests"))];break;
      }
      case "commerce": {
        const [products,memberships,orders]=await Promise.all([
          db.product.findMany({take,orderBy:order,select:{id:true,name:true,type:true,active:true}}),
          db.userMembership.findMany({take,orderBy:order,select:{id:true,status:true,user:{select:{name:true,email:true}}}}),
          db.bookOrder.findMany({take,orderBy:created,select:{id:true,status:true,product:{select:{name:true}}}}),
        ]);
        rows=[...products.map(p=>row(p.id,p.name,p.type,active(p.active),"/admin/products/"+p.id)),...memberships.map(p=>row(p.id,p.user?.name||p.user?.email||"Member","Membership",p.status,"/admin/memberships")),...orders.map(p=>row(p.id,p.product?.name||"Book order","Book order",p.status,"/admin/book-orders"))];break;
      }
      case "media": {
        const media=await db.mediaAsset.findMany({take,orderBy:created,select:{id:true,name:true,mimeType:true,alt:true}});
        rows=media.map(m=>row(m.id,m.name,m.mimeType,m.alt?"Alt text set":"No alt text","/admin/media",m.alt||undefined));break;
      }
      case "audit": {
        const audit=await db.auditLog.findMany({take,orderBy:created,select:{id:true,action:true,resource:true,actorEmail:true,createdAt:true}});
        rows=audit.map(a=>row(a.id,a.action,a.resource,a.createdAt.toISOString(),"/admin/audit",a.actorEmail||"System"));break;
      }
      case "analytics": case "settings": case "market": break;
    }
    return {key,rows,error:false};
  } catch (error) {
    console.error("[admin/workspace] failed to load recent records", key, error instanceof Error ? error.message : "Unknown error");
    return {key,rows:[],error:true};
  }
}
export type MembershipTrend = { month:string; count:number }[];
export async function loadMembershipTrend(): Promise<MembershipTrend | null> {
  try {
    const now=new Date();
    const intervals=Array.from({length:6},(_,i)=>{
      const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-5+i,1));
      const end=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,1));
      return {start,end,month:start.toLocaleDateString("en-US",{month:"short",year:"2-digit",timeZone:"UTC"})};
    });
    return await Promise.all(intervals.map(async p=>({month:p.month,count:await db.userMembership.count({where:{createdAt:{gte:p.start,lt:p.end}}})})));
  } catch {return null;}
}
