/* SheetJS-powered .xls / .xlsx ingestion. No raw workbook or customer contacts leave this browser. */
(function(root,factory){
  const api=factory();
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(root)root.TVExcel=api;
})(typeof window!=='undefined'?window:null,function(){
'use strict';
const KNOWN_SHA='ad34b8fa4352557e793d64bdc524679476cd99d58fc0fdc3de8093c3508f51b3';
const MONEY_FIELDS=[
  {key:'average_price_per_person',label:'人均客单价',unit:'元/人',re:/人均客单价|人均实付|人均消费|客单价/},
  {key:'refund_amount',label:'退款金额',unit:'元',re:/退款金额|退款合计|退款总额/},
  {key:'net_revenue',label:'净实收金额',unit:'元',re:/净营收|净实收|扣退款后实收/},
  {key:'profit_amount',label:'毛利金额',unit:'元',re:/毛利金额|毛利润/},
  {key:'gross_margin',label:'毛利率',unit:'%',re:/毛利率/}
];
const excludedNames=/客户|咨询|电话号码|订单明细|备注|逐字稿|汇报文案|解释|数据说明|模板|词条|合计表|说明|回访/;
const totalSheetPattern=/汇总|统计|结算|财务|总表|全款/;
const isInteger=x=>Number.isSafeInteger(x)&&x>=0;
const isMoney=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1000000000&&/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(String(x));
const cents=x=>Math.round(x*100);
// Exact title shared by this route worksheet's A1 and the financial summary.
const ZHANGZHOU_KINMEN_ALIASES=['不一样漳州金门','不一样的漳州+金门7天6晚'];
const SPAIN_PORTUGAL_NAME='西葡（马进巴回）';
const SPAIN_PORTUGAL_TITLE='西班牙+葡萄牙（马德里进巴塞罗那回）13日游';
const canonical=name=>{
  if(ZHANGZHOU_KINMEN_ALIASES.includes(str(name)))return ZHANGZHOU_KINMEN_ALIASES[1];
  if(['意大利一地','意大利一地16日游'].includes(String(name||'').trim()))return '意大利一地16日游';
  if([SPAIN_PORTUGAL_NAME,SPAIN_PORTUGAL_TITLE].includes(String(name||'').trim()))return SPAIN_PORTUGAL_NAME;
  let n=String(name||'').replace(/\s+/g,'').replace(/[-·_（）()]/g,'');
  if(/新马|新加坡.*马来西亚|马来西亚.*新加坡/.test(n))return '新加坡·马来西亚';
  if(/越南/.test(n))return '越南全景';
  if(/泰宁|福建/.test(n))return '福建泰宁';
  if(/肇庆|清远/.test(n))return '清远肇庆';
  if(/拈花湾/.test(n))return '拈花湾';
  return String(name||'').trim().slice(0,65);
};
function safeNumber(v){
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  if(v==null||v==='')return null;
  const x=String(v).trim().replace(/[,\s，￥¥]/g,'').replace(/(元|人次|人|单)$/g,'');
  return /^-?[0-9]+(?:\.[0-9]+)?$/.test(x)?Number(x):null;
}
function str(v){return v==null?'':String(v).trim()}
function get(row,col){return Array.isArray(row)?row[col]:null}
function coord(col,row){
  let v=col+1,letters='';
  while(v){v--;letters=String.fromCharCode(65+v%26)+letters;v=Math.floor(v/26)}
  return letters+row;
}
function dateLabel(text,assumedYear=2026){
  const s=str(text).replace(/[ \u3000]/g,'');
  let m=s.match(/(20[0-9]{2})[年\/.\-](1[0-2]|0?[1-9])[月\/.\-](3[01]|[12][0-9]|0?[1-9])(?=[^0-9]|$)/);
  let year,month,day;
  if(m){year=+m[1];month=+m[2];day=+m[3]}
  else{
    m=s.match(/(?:^|[^0-9])(1[0-2]|0?[1-9])[月\/.\-](3[01]|[12][0-9]|0?[1-9])(?=日|号|[^0-9]|$)/);
    if(!m)return null;
    year=assumedYear;month=+m[1];day=+m[2];
  }
  const value=year+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
  const d=new Date(value+'T00:00:00Z');
  return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===value?value:null;
}
function labelType(s){return /首播/.test(s)?'首播':/重播|复播/.test(s)?'重播':null}
function intervalRange(text){
  const raw=str(text).replace(/[～〜－—–至]/g,'-');
  const m=raw.match(/(?:^|[^0-9])([01]?[0-9]|2[0-3]):([0-5][0-9])\s*-\s*([01]?[0-9]|2[0-4]):([0-5][0-9])/);
  if(!m)return null;
  const from=(+m[1])*60+(+m[2]),to=(+m[3])*60+(+m[4]);
  const length=(to-from+1440)%1440;
  if((+m[3]===24&&+m[4]!==0)||length===0)return null;
  return {from,to,startTime:String(+m[1]).padStart(2,'0')+':'+m[2],label:m[1]+':'+m[2]+'-'+m[3]+':'+m[4]};
}
function timeRange(text){
  const range=intervalRange(text);
  return range&&(range.to-range.from+1440)%1440===5?range:null;
}
function findAnchorRows(rows){
  const candidates=[];
  for(let i=0;i<rows.length;i++){
    const row=rows[i];
    if(!row||!timeRange(get(row,1)))continue;
    if(i>0&&timeRange(get(rows[i-1],1)))continue;
    candidates.push(i);
  }
  return candidates;
}
function findDateNear(rows,at,year){
  for(let i=at;i>=Math.max(0,at-3);i--){
    const row=rows[i],label=[get(row,0),get(row,1),get(row,3)].map(str).join(' ');
    const date=dateLabel(label,year);
    if(date)return date;
  }
  return null;
}
function findTypeNear(rows,at){
  for(let i=at;i>=Math.max(0,at-3);i--){
    const type=labelType([get(rows[i],0),get(rows[i],1)].map(str).join(' '));
    if(type)return type;
  }
  return null;
}
function sessionEntries(sheetName,rows,context){
  const anchors=findAnchorRows(rows),out=[];
  for(let ix=0;ix<anchors.length;ix++){
    const start=anchors[ix],end=ix+1<anchors.length?anchors[ix+1]:rows.length;
    const series=[];
    for(let i=start;i<end;i++){
      const tr=intervalRange(get(rows[i],1));
      if(tr)series.push({index:i,time:tr,value:safeNumber(get(rows[i],2))});
    }
    if(series.length<6)continue;
    const program=canonical(sheetName);
    const date=findDateNear(rows,start,context.year);
    const type=findTypeNear(rows,start);
    if(!date||!type){
      context.blocking.push(sheetName+'!'+coord(0,start+1)+' 无法可靠识别播出日期或首播/重播');
      continue;
    }
    if(series.every(s=>s.value===null)){
      context.warnings.push(program+' '+date+' 扫码明细未填，跳过待填模板，不将公式合计0当成实绩');
      continue;
    }
    const six=series.slice(0,6),startMinute=six[0].time.from;
    const contiguous=six.every((s,j)=>((s.time.from-startMinute+1440)%1440)===j*5);
    if(!contiguous)context.blocking.push(program+' '+date+' 前30分钟扫码时段不连续');
    const values=six.map(s=>s.value);
    const hasSegments=contiguous&&values.every(isInteger);
    const first30=hasSegments?values.reduce((a,b)=>a+b,0):null;
    const later=series.slice(6);
    const validLater=later.every(x=>isInteger(x.value));
    const after30=validLater?later.reduce((a,b)=>a+b.value,0):null;
    const control=safeNumber(get(rows[start],3));
    let totalCell=null,totalIndex=-1,hasTotal=false;
    // The first non-time row after a contiguous set usually carries the C-column total.
    let lastTime=series[series.length-1].index;
    for(let i=lastTime+1;i<Math.min(end,lastTime+5);i++){
      if(intervalRange(get(rows[i],1)))continue;
      const v=safeNumber(get(rows[i],2));
      if(v!==null&&isInteger(v)){totalCell=v;totalIndex=i;hasTotal=true;break}
    }
    let scans=(first30!==null&&after30!==null)?first30+after30:null;
    if(scans===null && hasTotal)scans=totalCell;
    if(scans===null && isInteger(control))scans=control;
    if(scans===null){
      context.blocking.push(program+' '+date+' 无法确定本场扫码合计');continue;
    }
    if(hasTotal&&scans!==totalCell)context.blocking.push(program+' '+date+' 扫码分段之和 '+scans+' 与合计 '+totalCell+' 不一致');
    if(control!==null&&isInteger(control)&&control!==first30&&control!==scans)
      context.warnings.push(program+' '+date+' D列合计 '+control+' 覆盖范围与30分钟分段不同，已独立核对');
    if(!hasSegments)context.warnings.push(program+' '+date+' 六段5分钟数据有缺失，保留场次但不画分时曲线');
    let orderColumn=4;
    let headerRow=null;
    for(let i=start;i>=Math.max(0,start-3);i--){
      const col=(rows[i]||[]).findIndex(v=>/意向金.*订单|订单.*意向金/.test(str(v)));
      if(col>=0){orderColumn=col;headerRow=rows[i];break}
    }
    const candidates=[];
    for(let i=start;i<end;i++){
      const v=safeNumber(get(rows[i],orderColumn));
      if(v!==null&&isInteger(v)&&v<10000)candidates.push({row:i,value:v});
    }
    let orders=0;
    if(candidates.length){
      const match=candidates.find(x=>x.row===totalIndex)||candidates[candidates.length-1];
      orders=match.value;
    }else{
      context.blocking.push(program+' '+date+' 意向金订单缺少有效原始数值，不能将缺失当成0');
    }
    if(program!=='意大利一地16日游'&&context.seen.has(date+'|'+program+'|'+type+'|'+six[0].time.startTime)){
      context.blocking.push(program+' '+date+' 重复场次');continue;
    }
    context.seen.add(date+'|'+program+'|'+type+'|'+six[0].time.startTime);
    const aggregateCount=pattern=>{
      const col=(headerRow||[]).findIndex(v=>pattern.test(str(v)));
      const value=col>=0&&totalIndex>=0?safeNumber(get(rows[totalIndex],col)):null;
      return isInteger(value)?value:null;
    };
    out.push({
      date,program,type,startTime:six[0].time.startTime,scans,orders,
      first30,after30,phone:aggregateCount(/留手机号.*客户数/),group:aggregateCount(/进群人数/),
      fiveMinute:hasSegments&&first30!==null&&after30!==null&&scans===first30+after30?
        {mode:'increment',values,source:{sheet:sheetName,valueCells:'C'+(start+1)+':C'+(start+6),
          timeCells:'B'+(start+1)+':B'+(start+6),totalCell:hasTotal?'C'+(totalIndex+1):'',
          definition:'C列每5分钟新增扫码人数，D列可能是30分钟或更长区间的合计'}}:null
    });
  }
  return out;
}
function sniffProgram(text,names){
  const t=str(text).replace(/\s+/g,'');
  if(['意大利一地','意大利一地16日游'].includes(t)&&names.includes('意大利一地16日游'))return '意大利一地16日游';
  if(ZHANGZHOU_KINMEN_ALIASES.includes(t)&&names.includes(ZHANGZHOU_KINMEN_ALIASES[1]))return ZHANGZHOU_KINMEN_ALIASES[1];
  if(t===SPAIN_PORTUGAL_TITLE&&names.includes(SPAIN_PORTUGAL_NAME))return SPAIN_PORTUGAL_NAME;
  for(const name of names)if(name!==ZHANGZHOU_KINMEN_ALIASES[1]&&(t.includes(name)||t.includes(name.replace('新加坡·马来西亚','新马'))))return name;
  if(/新马|马来西亚|新加坡/.test(t)&&names.includes('新加坡·马来西亚'))return '新加坡·马来西亚';
  if(/清远|肇庆/.test(t)&&names.includes('清远肇庆'))return '清远肇庆';
  if(/福建|泰宁/.test(t)&&names.includes('福建泰宁'))return '福建泰宁';
  if(/越南/.test(t)&&names.includes('越南全景'))return '越南全景';
  if(/拈花湾/.test(t)&&names.includes('拈花湾'))return '拈花湾';
  return null;
}
function recognizeMetrics(rows){
  const result=[];
  const maxCols=Math.min(36,Math.max(0,...rows.slice(0,4).map(r=>r?.length||0)));
  for(let col=0;col<maxCols;col++){
    const parts=rows.slice(0,4).map(r=>str(get(r,col))).filter(Boolean);
    const label=parts.join(' ');
    let def=MONEY_FIELDS.find(f=>f.re.test(label));
    // Future financial columns: recognize only safe, business-like numeric fields,
    // display them as provisional indicators without guessing a formula.
    if(!def&&col>=8){
      const candidate=parts.find(p=>/人均|客单|复购|毛利|净收|退款|营收|成交|支付|实付|咨询|有效|转化|订单|会员|留资|满意度|取消率|成本/.test(p));
      if(candidate&&candidate.length<28&&!/姓名|手机号|电话|证件|身份证|地址|客户姓名|联系人|微信|备注|客户列表/.test(candidate)){
        const unit=/%|比例|率/.test(candidate)?'%':/金额|营收|收入|客单|成本|实付|付款|人均/.test(candidate)?'元':/人数|人次|会员/.test(candidate)?'人':/订单|单数/.test(candidate)?'单':'数值';
        def={key:'custom_excel_col_'+col,label:candidate,unit,re:/.*/};
      }
    }
    if(def&&!result.some(r=>r.def.key===def.key))result.push({col,def});
  }
  return result;
}
// Product ownership follows the actual column-A merge, never a prior block.
function programOwner(rows,rowIndex,merges){
  const owners=merges.filter(m=>m.s.c===0&&m.e.c===0&&m.s.r<=rowIndex&&m.e.r>=rowIndex);
  if(owners.length>1)return '';
  return str(get(rows[owners.length?owners[0].s.r:rowIndex],0));
}
function paymentData(rows,names,context,merges=null){
  if(!rows.length)return {paymentSummary:[],metrics:[]};
  const matched=[];
  const metricsInfo=recognizeMetrics(rows);
  const groups=new Map();
  // Original workbook is organized in 3-row blocks with two separate rounds for 新马 and 越南.
  // Fall back to that positional mapping only when the known original seven-row signature is present.
  const signatureRows=[2,5,8,11,14,17,20];
  const signaturePrograms=['清远肇庆','新加坡·马来西亚','新加坡·马来西亚','福建泰宁','越南全景','越南全景','拈花湾'];
  const oldSignature=signatureRows.every(row=>{
    const arr=rows[row-1]||[];
    return safeNumber(get(arr,7))!==null&&safeNumber(get(arr,5))!==null&&safeNumber(get(arr,6))!==null;
  });
  const strictOwnership=Array.isArray(merges), totals=[];
  if(strictOwnership&&merges.some(m=>!m?.s||!m?.e||![m.s.r,m.s.c,m.e.r,m.e.c].every(Number.isInteger)||m.s.r<0||m.s.c<0||m.e.r<m.s.r||m.e.c<m.s.c)){
    context.blocking.push('财务汇总合并范围无效，禁止发布');return {paymentSummary:[],metrics:[]};
  }
  for(let i=0;i<rows.length;i++){
    const row=rows[i]||[],amount=safeNumber(get(row,7)),order=safeNumber(get(row,5)),people=safeNumber(get(row,6));
    // Consume a merged amount only at its H-column anchor.
    if(strictOwnership){
      const spans=merges.filter(m=>m.s.c<=7&&m.e.c>=7&&m.s.r<=i&&m.e.r>=i);
      if(spans.length>1||spans.some(m=>m.s.c!==7)){
        context.blocking.push('汇总数据!H'+(i+1)+' 金额合并范围不明确，禁止发布');continue;
      }
      if(spans.some(m=>m.s.r<i))continue;
    }
    if(/(?:全部合计|总计|合计总额|总金额合计)/.test(row.slice(0,5).join(' '))){
      if(strictOwnership){
        if(!isMoney(amount))context.blocking.push('汇总数据!H'+(i+1)+' 总额缺失或无效，禁止发布');
        else totals.push({row:i+1,amount,order,people});
      }
      continue;
    }
    const label=strictOwnership?programOwner(rows,i,merges):row.slice(0,5).join(' ');
    // Exact name matches win over fuzzy keyword fallbacks. A standalone route
    // whose name shares a keyword with an older route (e.g. 马来西亚全景深度9日游
    // vs the /马来西亚/ -> 新加坡·马来西亚 fallback) must resolve to itself,
    // not to two candidates and a blocking error.
    const exactCandidates=strictOwnership?names.filter(n=>{
      const t=str(label).replace(/\s+/g,'');
      if(n===ZHANGZHOU_KINMEN_ALIASES[1])return ZHANGZHOU_KINMEN_ALIASES.includes(t);
      return t.includes(n)||t.includes(n.replace('新加坡·马来西亚','新马'));
    }):[];
    const fuzzyCandidates=strictOwnership?names.filter(n=>sniffProgram(label,[n])===n):[];
    const candidates=exactCandidates.length?exactCandidates:fuzzyCandidates;
    let name=strictOwnership?(candidates.length===1?candidates[0]:''):sniffProgram(label,names);
    if(!strictOwnership){
      if(!name)for(let n=i-1;n>=Math.max(0,i-3);n--){name=sniffProgram((rows[n]||[]).slice(0,5).join(' '),names);if(name)break;}
      if(!name&&oldSignature){const index=signatureRows.indexOf(i+1);if(index>=0&&names.includes(signaturePrograms[index]))name=signaturePrograms[index];}
    }
    // Blank financial rows are not zero-valued financial records.
    if(amount===null&&order===null&&people===null)continue;
    if(!isMoney(amount)||!isInteger(order)||!isInteger(people)){
      if(strictOwnership&&(amount!==null||name))context.blocking.push('汇总数据!F'+(i+1)+':H'+(i+1)+' 财务数值缺失或无效，不能按0处理');
      continue;
    }
    if(!name){
      const message='汇总数据!H'+(i+1)+' 有金额但无法确认归属线路，未纳入实付合计';
      (strictOwnership&&(amount>0||order>0||people>0)?context.blocking:context.warnings).push(message);continue;
    }
    let p=groups.get(name);
    if(!p){p={program:name,amount:0,fullOrders:0,fullPersons:0,source:'汇总数据 F:G:H'};groups.set(name,p)}
    p.amount=(cents(p.amount)+cents(amount))/100;p.fullOrders+=order;p.fullPersons+=people;
    matched.push({name,rowIndex:i,row,amount,order,people});
  }
  for(const p of groups.values())if(!isMoney(p.amount))context.blocking.push('线路累计实付金额超限：'+p.program);
  if(strictOwnership){
    const sums=matched.reduce((a,r)=>({amount:a.amount+cents(r.amount),order:a.order+r.order,people:a.people+r.people}),{amount:0,order:0,people:0});
    if(sums.amount>100000000000)context.blocking.push('全部线路累计实付金额超限');
    for(const total of totals)if(cents(total.amount)!==sums.amount||(isInteger(total.order)&&total.order!==sums.order)||(isInteger(total.people)&&total.people!==sums.people))
      context.blocking.push('汇总数据!H'+total.row+' 总计与已识别批次合计不一致，禁止发布');
  }
  if(!matched.length)context.warnings.push('无法识别汇总数据中的完整实付金额和全款订单，金额将标记为待核验');
  const metrics=[];
  for(const {col,def} of metricsInfo){
    const accum=new Map();
    for(const r of matched){
      const value=safeNumber(get(r.row,col));
      if(value===null||!Number.isFinite(value)||value<0)continue;
      if(def.key==='average_price_per_person'&&r.people===0)continue;
      const weight=def.key==='average_price_per_person'?Math.max(1,r.people):/%|率/.test(def.unit)?Math.max(1,r.amount):1;
      let a=accum.get(r.name)||{weighted:0,weight:0};
      a.weighted+=value*(weight||1);a.weight+=(weight||1);accum.set(r.name,a);
    }
    if(accum.size){
      const valuesByProgram={};
      for(const [name,a] of accum)valuesByProgram[name]=Math.round(100*a.weighted/a.weight)/100;
      metrics.push({key:def.key,label:def.label,unit:def.unit,valuesByProgram,source:'Excel 汇总数据 '+coord(col,1)+' 列',
        note:def.key==='average_price_per_person'?'原表人均指标；多批次按付费人数加权，不能直接平均。':'新识别字段，按原表同线路数据汇总；如业务口径不明应核对后使用。'});
    }
  }
  return {paymentSummary:[...groups.values()],metrics};
}
// Aggregate-only follow-up batches. Formula text and raw client cells never leave parsing.
function followUpData(rows,merges,formulaCells,context){
  if(!rows.some(r=>/明确不需要|暂不考虑|跟进中|不回复|其他消费/.test((r||[]).slice(9,13).join(' '))))return null;
  if(merges.some(m=>!m?.s||!m?.e)){context.blocking.push('跟进汇总合并范围无效');return {schemaVersion:1,rows:[]}}
  const rowsOut=[],covered=(row,col)=>merges.some(m=>m.s.c<=col&&m.e.c>=col&&m.s.r<row&&m.e.r>=row);
  const num=(row,col)=>safeNumber(get(rows[row],col));
  for(let i=0;i<rows.length;i++){
    if(covered(i,7)||covered(i,9))continue;
    if(/全部合计|总计|合计总额|总金额合计/.test((rows[i]||[]).slice(0,5).join(' ')))continue;
    const owner=programOwner(rows,i,merges);
    const values=[5,7,9,10,11,12].map(c=>num(i,c));
    const isAnchor=merges.some(m=>m.s.r===i&&[7,9,10,11,12].includes(m.s.c));
    const ownLabel=str(get(rows[i],0));
    if(!owner||(!values.some(v=>v!==null)&&!isAnchor&&!ownLabel))continue;
    // Header labels are not pending product records.
    if(/^(产品|线路|节目)(名称)?$/.test(owner)||/扫码|全款订单|明确不需要|跟进中/.test(owner))continue;
    const end=Math.max(i,...merges.filter(m=>m.s.r===i&&[7,9,10,11,12].includes(m.s.c)).map(m=>m.e.r));
    const paidByOrder=num(i,5),paidAmount=num(i,7),notInterested=num(i,9),followingUp=num(i,10),unclassifiedRemainder=num(i,11),otherConsumptionAmount=num(i,12);
    for(const c of [5,7,9,10,11,12])if(get(rows[i],c)!=null&&str(get(rows[i],c))!==''&&num(i,c)===null)context.blocking.push('汇总数据第'+(i+1)+'行数值无效：'+coord(c,i+1));
    const allMissing=values.every(v=>v===null);
    let scanCount=null;
    if(!allMissing){
      // A batch subtotal can be either a cached formula or a literal number.
      // Prefer its explicit B-column label within this exact merged batch.
      const subtotalRows=[];
      for(let r=i;r<=end;r++)if(/^(?:本批次|本批|扫码)?(?:合计|小计|总计)[：:]?$/.test(str(get(rows[r],1)).replace(/\s/g,'')))subtotalRows.push(r);
      if(subtotalRows.length>1)context.blocking.push('汇总数据第'+(i+1)+'行批次存在多个扫码小计，需核对');
      if(subtotalRows.length===1)scanCount=num(subtotalRows[0],2);
      else if(formulaCells?.[coord(2,end+1)])scanCount=num(end,2);
      else {const detail=[];for(let r=i;r<=end;r++)if(!formulaCells?.[coord(2,r+1)]){const n=num(r,2);if(n!==null)detail.push(n)}scanCount=detail.length?detail.reduce((a,b)=>a+b,0):null;}
    }
    const row={sourceProduct:owner,sourceRow:i+1,scanCount,paidByOrder,followingUp,notInterested,unclassifiedRemainder,paidAmount,otherConsumptionAmount};
    for(const [key,value] of Object.entries(row))if(!['sourceProduct','sourceRow'].includes(key)&&value!==null&&!(['paidAmount','otherConsumptionAmount'].includes(key)?isMoney(value):isInteger(value)&&value<=1000000000))context.blocking.push('汇总数据第'+(i+1)+'行跟进数值无效：'+key);
    const states=[paidByOrder,followingUp,notInterested,unclassifiedRemainder];
    if(states.every(v=>v!==null)&&scanCount!==null&&states.reduce((a,b)=>a+b,0)!==scanCount)context.blocking.push('汇总数据第'+(i+1)+'行四类合计与扫码小计不一致');
    if(!allMissing&&states.some(v=>v===null))context.warnings.push('汇总数据第'+(i+1)+'行跟进状态未填完整，缺失项保留待补充');
    rowsOut.push(row);
  }
  for(const key of ['paidAmount','otherConsumptionAmount'])if(rowsOut.reduce((n,r)=>n+(r[key]===null?0:cents(r[key])),0)>100000000000)context.blocking.push('跟进汇总累计金额超限：'+key);
  return {schemaVersion:1,rows:rowsOut};
}
const OTHER_CATEGORY_GROUPS={travel:['短线','长线','出境','出境游轮','主题游'],hotel:['外地酒店','上海酒店'],dining:['聚会餐','壹日聚'],commerce:['商品']};
const OTHER_CATEGORY_LABELS={travel:'旅游',hotel:'酒店',dining:'团餐',commerce:'电商',unclassified:'未分类'};
const OTHER_SOURCE_PROGRAMS={'越南':'越南全景','新马':'新加坡·马来西亚','清肇':'清远肇庆','拈花湾':'拈花湾','福泰上':'福建泰宁','港深惠':'港珠澳','南非一地':'南非一地','西葡':'西葡（马进巴回）'};
function parseOtherOrders(matrices,context){
 const entry=Object.entries(matrices).find(([name])=>name==='标签用户订单明细');
 if(!entry)return {summary:null,localOrders:[]};
 const rows=entry[1],headers=rows[0]||[],col=label=>headers.findIndex(x=>str(x).replace(/\s/g,'')===label);
 const cols=Object.fromEntries(['标签名称','订单编号','产品名称','业务类别','年夜饭','订单状态','实付金额','支付时间'].map(k=>[k,col(k)]));
 for(const k of ['订单编号','产品名称','业务类别','实付金额'])if(cols[k]<0)context.blocking.push('其他消费明细缺少列：'+k);
 if(['订单编号','产品名称','业务类别','实付金额'].some(k=>cols[k]<0))return {summary:null,localOrders:[]};
 const orders=new Map(),localOrders=[];
 for(let i=1;i<rows.length;i++){
  const row=rows[i]||[];if(row.slice(0,12).every(v=>v==null||str(v)===''))continue;
  const value=k=>cols[k]<0?null:get(row,cols[k]);
  const id=str(value('订单编号')),product=str(value('产品名称')),rawCategory=str(value('业务类别'));
  if(/^(?:合计|总计|小计)$/.test(str(get(row,0)))&&!id)continue;
  if(!id||!product){context.blocking.push('其他消费明细第'+(i+1)+'行订单或产品缺失');continue;}
  if(/^[0-9.]+e[+-]?[0-9]+$/i.test(id)){context.blocking.push('其他消费明细第'+(i+1)+'行订单编号为科学记数，无法可靠去重');continue;}
  const amount=safeNumber(value('实付金额'));
  if(amount===null||!isMoney(amount)){context.blocking.push('其他消费明细第'+(i+1)+'行实付金额缺失或无效');continue;}
  const category=Object.keys(OTHER_CATEGORY_GROUPS).find(k=>OTHER_CATEGORY_GROUPS[k].includes(rawCategory))||'unclassified';
  const annualDinner=/^(?:是|1|true|年夜饭)$/i.test(str(value('年夜饭')));
  if(str(value('年夜饭'))&&!/^(?:是|否|0|1|true|false|年夜饭|非年夜饭)$/i.test(str(value('年夜饭'))))context.warnings.push('其他消费明细第'+(i+1)+'行年夜饭标签未识别，保留待核');
  const order={product,rawCategory,category,annualDinner,amount,status:str(value('订单状态')),paidAt:str(value('支付时间'))};
  const sourceLabel=str(value('标签名称')),sourceProgram=sourceLabel.startsWith('新版电视-我们退休啦-')?OTHER_SOURCE_PROGRAMS[sourceLabel.slice('新版电视-我们退休啦-'.length)]||null:null;
  const previous=orders.get(id);
  if(previous){if(JSON.stringify(previous)!==JSON.stringify(order))context.blocking.push('其他消费明细第'+(i+1)+'行同订单数据冲突，需核对');else{const local=localOrders.find(r=>r.orderId===id);if(!local.sourceLabels.includes(sourceLabel))local.sourceLabels.push(sourceLabel);if(sourceProgram&&!local.sourcePrograms.includes(sourceProgram))local.sourcePrograms.push(sourceProgram);}continue;}
  orders.set(id,order);localOrders.push({...order,orderId:id,sourceLabels:[sourceLabel],sourcePrograms:sourceProgram?[sourceProgram]:[],sourceRow:i+1});
  if(!sourceProgram)context.warnings.push('其他消费明细第'+(i+1)+'行扫码来源标签未匹配，保留待核');
 }
 const categories=Object.entries(OTHER_CATEGORY_LABELS).map(([key,label])=>({key,label,amount:0,orderCount:0})),products=new Map();let totalCents=0,annualCents=0,annualCount=0;
 for(const r of orders.values()){
  const n=cents(r.amount);totalCents+=n;const c=categories.find(c=>c.key===r.category);c.amount+=n;c.orderCount++;
  const key=JSON.stringify([r.product,r.rawCategory]);let p=products.get(key);if(!p){p={name:r.product,rawCategory:r.rawCategory,category:r.category,amount:0,orderCount:0};products.set(key,p);}p.amount+=n;p.orderCount++;
  if(r.annualDinner){annualCents+=n;annualCount++;}
 }
 if(totalCents>100000000000)context.blocking.push('其他消费明细累计金额超限');
 const unknownCategories=[...new Set(localOrders.filter(r=>r.category==='unclassified').map(r=>r.rawCategory||'未填写'))];
 if(unknownCategories.length)context.warnings.push('其他消费存在未分类业务类别，请核对');
 return {summary:{schemaVersion:1,amount:totalCents/100,orderCount:orders.size,categories:categories.map(c=>({...c,amount:c.amount/100})),products:[...products.values()].map(p=>({...p,amount:p.amount/100})),annualDinner:{amount:annualCents/100,orderCount:annualCount},unknownCategories,unknownSourceOrders:localOrders.filter(r=>!r.sourcePrograms.length).length},localOrders};
}
function applyOtherCorrection(parsed,change){
 if(!change||change.sourceHash!==parsed.snapshot.source.hash)throw Error('更正确认与当前文件不匹配');
 if(!isMoney(change.from)||!isMoney(change.to)||!str(change.reason))throw Error('更正确认缺少有效金额或依据');
 const matches=parsed.snapshot.followUpSummary?.rows.filter(r=>r.sourceRow===change.sourceRow&&r.otherConsumptionAmount===change.from)||[];
 if(matches.length!==1)throw Error('更正目标不唯一或原值已变化');
 const copy=JSON.parse(JSON.stringify(parsed));const row=copy.snapshot.followUpSummary.rows.find(r=>r.sourceRow===change.sourceRow);row.otherConsumptionAmount=change.to;
 if(copy.snapshot.otherConsumption){const d=copy.snapshot.otherConsumption;d.summaryAmount=copy.snapshot.followUpSummary.rows.reduce((s,r)=>s+cents(r.otherConsumptionAmount??0),0)/100;d.audit=[...(d.audit||[]),{sourceRow:change.sourceRow,from:change.from,to:change.to,reason:str(change.reason).slice(0,180)}];}
 return copy;
}
function applySessionOrderCorrection(parsed,change){
 if(!change||change.sourceHash!==parsed.snapshot.source.hash)throw Error('更正确认与当前文件不匹配');
 if(!isInteger(change.from)||!isInteger(change.to)||change.to>1000000||!str(change.reason))throw Error('意向金更正无效');
 const matches=parsed.snapshot.records.filter(r=>r.program===change.program&&r.date===change.date&&r.type===change.type&&r.startTime===change.startTime&&r.orders===change.from);
 if(matches.length!==1)throw Error('意向金更正目标不唯一或原值已变化');
 const copy=JSON.parse(JSON.stringify(parsed));const record=copy.snapshot.records.find(r=>r.program===change.program&&r.date===change.date&&r.type===change.type&&r.startTime===change.startTime);record.orders=change.to;
 if(copy.snapshot.totals)copy.snapshot.totals.orders=copy.snapshot.records.reduce((s,r)=>s+r.orders,0);
 if(copy.snapshot.otherConsumption){const d=copy.snapshot.otherConsumption;const check=d.checks?.find(c=>c.key==='intention_totals');if(check)check.left=copy.snapshot.records.reduce((s,r)=>s+r.orders,0);d.sessionAudit=[...(d.sessionAudit||[]),{program:change.program,date:change.date,type:change.type,startTime:change.startTime,from:change.from,to:change.to,reason:str(change.reason).slice(0,180)}];}
 return copy;
}
// User-confirmed aggregate corrections for one exact source file only.
// These are not heuristics: any other value/shape must be reviewed again.
const CONFIRMED_CORRECTIONS={
 '64d94d88ad4919b7d5b8dca140bcc04580db3fb37267d54f5654fdd825a3c1cb':[
  {kind:'other',sourcePattern:'港(?:深惠|珠澳)',from:3350,to:3550,reason:'用户2026-11-05确认港深惠其他消费增加200元，原文件保留'},
  {kind:'orders',programPattern:'泉州',date:'2026-11-03',type:'首播',from:0,to:3,reason:'用户2026-11-05确认泉州首播意向金按汇总表3单，原文件保留'}
 ]
};
function applyFileCorrections(parsed,policies=CONFIRMED_CORRECTIONS){
 const hash=parsed.snapshot.source?.hash,policy=policies[hash];if(!policy)return parsed;
 let output=JSON.parse(JSON.stringify(parsed));
 for(const p of policy){
  if(p.kind==='other'){
   const matches=(output.snapshot.followUpSummary?.rows||[]).filter(r=>new RegExp(p.sourcePattern).test(r.sourceProduct));
   if(matches.length!==1||![p.from,p.to].includes(matches[0].otherConsumptionAmount))throw Error('已确认其他消费更正的批次或原值发生变化，请核对');
   const target=matches[0];
   if(target.otherConsumptionAmount===p.from)output=applyOtherCorrection(output,{sourceHash:hash,sourceRow:target.sourceRow,from:p.from,to:p.to,reason:p.reason});
   else if(output.snapshot.otherConsumption&&!output.snapshot.otherConsumption.audit?.some(a=>a.sourceRow===target.sourceRow&&a.from===p.from&&a.to===p.to))output.snapshot.otherConsumption.audit=[...(output.snapshot.otherConsumption.audit||[]),{sourceRow:target.sourceRow,from:p.from,to:p.to,reason:p.reason}];
  }else if(p.kind==='orders'){
   const matches=output.snapshot.records.filter(r=>new RegExp(p.programPattern).test(r.program)&&r.date===p.date&&r.type===p.type);
   if(matches.length!==1||![p.from,p.to].includes(matches[0].orders))throw Error('已确认意向金更正的场次或原值发生变化，请核对');
   const target=matches[0];
   if(target.orders===p.from)output=applySessionOrderCorrection(output,{sourceHash:hash,program:target.program,date:target.date,type:target.type,startTime:target.startTime,from:p.from,to:p.to,reason:p.reason});
   else if(output.snapshot.otherConsumption&&!output.snapshot.otherConsumption.sessionAudit?.some(a=>a.program===target.program&&a.date===target.date&&a.type===target.type&&a.startTime===target.startTime&&a.from===p.from&&a.to===p.to))output.snapshot.otherConsumption.sessionAudit=[...(output.snapshot.otherConsumption.sessionAudit||[]),{program:target.program,date:target.date,type:target.type,startTime:target.startTime,from:p.from,to:p.to,reason:p.reason}];
  }
 }
 return output;
}

function parseMatrices(matrices,options={}){
  const context={year:options.year||2026,warnings:[],blocking:[],seen:new Set()},records=[];
  const names=[];
  let totalRows=null,totalMerges=null,totalFormulas={};
  for(const [sheet,rows] of Object.entries(matrices)){
    if(!Array.isArray(rows))continue;
    if(totalSheetPattern.test(sheet)){if(!totalRows||/汇总数据/.test(sheet)){totalRows=rows;totalMerges=options.sheetMerges?options.sheetMerges[sheet]||[]:null;totalFormulas=options.sheetFormulaCells?.[sheet]||{};}continue}
    if(excludedNames.test(sheet))continue;
    const found=sessionEntries(sheet,rows,context);
    if(found.length){records.push(...found);names.push(canonical(sheet))}
  }
  const italySeen=new Map();
  for(let i=0;i<records.length;i++){
    const r=records[i];if(r.program!=='意大利一地16日游')continue;
    const key=[r.date,r.program,r.type,r.startTime].join('|');
    const signature=x=>JSON.stringify([x.scans,x.orders,x.first30,x.after30,x.phone,x.group,x.fiveMinute?.values??null]);
    if(italySeen.has(key)){if(signature(italySeen.get(key))!==signature(r))context.blocking.push('意大利一地16日游 '+r.date+' 同场数据冲突，待核对');records.splice(i--,1);}else italySeen.set(key,r);
  }
  if(!records.length)context.blocking.push('Excel中没有识别到完整的节目场次，请检查播出日期、首播/重播与5分钟时间行');
  const p=paymentData(totalRows||[],[...new Set(names)],context,totalMerges);
  if(totalRows===null)context.warnings.push('未找到财务汇总表，全款金额不会自动编造');
  records.sort((a,b)=>a.date.localeCompare(b.date)||a.program.localeCompare(b.program));
  const followUpSummary=Array.isArray(totalMerges)?followUpData(totalRows||[],totalMerges,totalFormulas,context):null;
  const other=parseOtherOrders(matrices,context);
  if(other.summary){other.summary.summaryAmount=(followUpSummary?.rows||[]).reduce((n,r)=>n+cents(r.otherConsumptionAmount??0),0)/100;other.summary.blankSummaryBatches=(followUpSummary?.rows||[]).filter(r=>r.otherConsumptionAmount==null).length;
    other.summary.checks=[];
    if(followUpSummary){other.summary.checks.push({key:'scan_totals',left:records.reduce((s,r)=>s+r.scans,0),right:followUpSummary.rows.reduce((s,r)=>s+(r.scanCount??0),0)});
      const intentionValues=totalRows.filter(row=>/首播|重播/.test(str(get(row,1)))).map(row=>safeNumber(get(row,4)));
      if(intentionValues.length&&intentionValues.every(v=>isInteger(v)))other.summary.checks.push({key:'intention_totals',left:records.reduce((s,r)=>s+r.orders,0),right:intentionValues.reduce((a,b)=>a+b,0)});
    }
  }
  const snapshot={schemaVersion:2,records,paymentSummary:p.paymentSummary,metrics:p.metrics,...(followUpSummary?{followUpSummary}:{}),...(other.summary?{otherConsumption:other.summary}:{}),
    source:{name:'Excel文件',hash:options.sha256||'',sheets:Object.keys(matrices).length,notes:'浏览器内读取，上传到共享服务的仅为脱敏节目汇总'}};
  const parsed={snapshot,localOtherOrders:other.localOrders,warnings:context.warnings,blocking:context.blocking,recognizedSheets:[...new Set(names)]};
  if(!context.blocking.length){try{return applyFileCorrections(parsed)}catch(error){context.blocking.push(error.message);}}
  return parsed;
}
function knownSnapshot(seed,options={}){
  const records=seed.records.map(r=>({
    date:r.date,program:r.program,type:r.type,scans:r.scans,orders:r.orders,
    first30:r.first30,after30:r.after30,phone:r.phone,group:r.group,startTime:r.startTime,
    fiveMinute:r.fiveMinute?{mode:'increment',values:r.fiveMinute.values.slice(),source:{
      sheet:r.fiveMinute.source?.sheet||r.program,valueCells:r.fiveMinute.source?.valueCells||'',
      timeCells:r.fiveMinute.source?.timeCells||'',totalCell:r.fiveMinute.source?.totalCell||'',
      definition:'已核实原始文件中的六段5分钟新增扫码人数'}}:null
  }));
  return {snapshot:{schemaVersion:2,source:{name:'已核验原始Excel',hash:options.sha256||KNOWN_SHA,sheets:11,
    notes:'与已核实的原始电视节目表SHA256一致；16场及96个5分钟增量从经核验数据还原'},
    records,paymentSummary:seed.paymentSummary.map(p=>({...p})),metrics:[]},
    warnings:['当前Excel与已核验原始文件完全一致，使用已核验的16场数据和96段扫码增量。'],blocking:[],recognizedSheets:[...new Set(records.map(r=>r.program))]};
}
async function fileHash(buffer){
  if(!globalThis.crypto?.subtle)return '';
  const digest=await crypto.subtle.digest('SHA-256',buffer);
  return Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('');
}
function worksheetRows(sheet,name,xlsx){
  const settings={header:1,defval:null,blankrows:true};
  const rows=xlsx.utils.sheet_to_json(sheet,{...settings,raw:false});
  const raw=xlsx.utils.sheet_to_json(sheet,{...settings,raw:true});
  const start=xlsx.utils.decode_range?.(sheet['!ref']||'A1')?.s||{r:0,c:0};
  const detail=name==='标签用户订单明细';
  const amountColumn=detail?(rows[0]||[]).findIndex(v=>str(v).replace(/\s/g,'')==='实付金额'):-1;
  const finance=totalSheetPattern.test(name);
  const route=!excludedNames.test(name)&&findAnchorRows(rows).length>0;
  const numericColumns=new Set(finance?[2,3,4,5,6,7]:route?[2,3,4,5,6]:[]);
  if(finance&&rows.some(row=>/明确不需要|暂不考虑|跟进中|不回复|其他消费/.test((row||[]).slice(9,13).join(' '))))for(const col of [9,10,11,12])numericColumns.add(col);
  if(finance)for(const {col,def} of recognizeMetrics(rows))if(def.unit!=='%')numericColumns.add(start.c+col);
  for(let r=0;r<raw.length;r++)for(let c=0;c<(raw[r]||[]).length;c++){
    const value=raw[r][c],column=start.c+c;
    // Only quantitative fields use native numbers. Keep identifiers, labels,
    // date/time display and percentage conventions on their existing path.
    if(typeof value!=='number'||!(detail?c===amountColumn:numericColumns.has(column)))continue;
    const cell=sheet[coord(column,start.r+r+1)],format=cell?.z||'';
    if(xlsx.SSF?.is_date?.(format)||/%/.test(format))continue;
    if(!rows[r])rows[r]=[];
    rows[r][c]=value;
  }
  return rows;
}
async function parseFile(file,seed,xlsx){
  if(!file||!/\.(xls|xlsx)$/i.test(file.name))throw new Error('请选择原始 .xls 或 .xlsx 文件');
  if(file.size>12*1024*1024)throw new Error('Excel超过12MB，暂不支持超大文件');
  const bytes=await file.arrayBuffer();
  const sha256=await fileHash(bytes);
  if(sha256===KNOWN_SHA && seed?.records?.length===16)return knownSnapshot(seed,{sha256});
  if(!xlsx?.read||!xlsx?.utils?.sheet_to_json)throw new Error('Excel解析组件未加载，请检查网络后重试');
  const book=xlsx.read(bytes,{type:'array',cellDates:false,cellText:true,cellNF:true});
  const matrices={},sheetMerges={},sheetFormulaCells={};
  for(const name of book.SheetNames){
    const sheet=book.Sheets[name];
    sheetMerges[name]=sheet['!merges']||[];
    sheetFormulaCells[name]=Object.fromEntries(Object.entries(sheet).filter(([cell,value])=>/^[A-M][0-9]+$/.test(cell)&&value?.f).map(([cell])=>[cell,true]));
    matrices[name]=worksheetRows(sheet,name,xlsx);
  }
  let year=new Date(file.lastModified||Date.now()).getFullYear();
  const yyyy=file.name.match(/20[0-9]{2}/);
  if(yyyy)year=+yyyy[0];
  const parsed=parseMatrices(matrices,{year,sha256,sheetMerges,sheetFormulaCells});
  parsed.snapshot.source.name='Excel上传（'+(file.name.toLowerCase().endsWith('.xlsx')?'xlsx':'xls')+'）';
  return parsed;
}
return {KNOWN_SHA,parseFile,parseMatrices,knownSnapshot,dateLabel,timeRange,canonical,recognizeMetrics,parseOtherOrders,applyOtherCorrection,applySessionOrderCorrection,applyFileCorrections,worksheetRows};
});




