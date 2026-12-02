// scripts/input-inventory.js (EAMS Input Validation Plan, IV1-T5)
// Static scan of every Express route handler: which inputs each reads, and where client values
// reach MongoDB filters/ids/updates, RegExp, file paths, JSON.parse, response headers or computed keys
// without a recognised check. Intra-procedural: values passed into helper functions are not followed.
// Usage: node scripts/input-inventory.js <repoRoot> <outDir>   -> writes <outDir>/routes.json and prints totals
// Needs acorn and acorn-walk as dev dependencies: npm i -D acorn acorn-walk

// AST scan of Express route handlers for input handling. Usage: node scan.js <repoRoot> <outDir>
const fs = require('fs'), path = require('path');
const acorn = require('acorn');           // npm i -D acorn acorn-walk
const walk = require('acorn-walk');
if (process.argv.includes('--models')) {
  runModelsAudit(process.cwd());
  process.exit(0);
}
const root = process.argv[2], outDir = process.argv[3] || '.';

function hasMaxLengthOpt(schemaType) {
  const opts = schemaType?.options || {};
  if (opts.maxlength !== undefined || opts.maxLength !== undefined) return true;
  if (schemaType?.caster?.options && (schemaType.caster.options.maxlength !== undefined || schemaType.caster.options.maxLength !== undefined)) return true;
  return Array.isArray(schemaType?.validators) && schemaType.validators.some(v => v.type === 'maxlength');
}

function hasArrayCapOpt(schemaType) {
  const opts = schemaType?.options || {};
  if (opts.maxItems !== undefined || opts.validate) return true;
  return Array.isArray(schemaType?.validators) && schemaType.validators.length > 0;
}

function runModelsAudit(repoRoot) {
  const M = require(path.join(repoRoot, 'models'));
  const seen = new Set();
  const unboundedStrings = [];
  const uncappedSubdocArrays = [];
  let totalStringFields = 0;
  let totalSubdocArrays = 0;

  function scanSchema(modelName, schema, prefix = '') {
    schema.eachPath((pathName, st) => {
      if (pathName === '_id' || pathName === '__v' || pathName === 'id') return;
      const fullPath = prefix ? `${prefix}.${pathName}` : pathName;
      if (st.instance === 'String' || (st.instance === 'Array' && st.caster?.instance === 'String')) {
        totalStringFields++;
        if (!hasMaxLengthOpt(st)) {
          unboundedStrings.push({ model: modelName, path: fullPath, isArray: st.instance === 'Array' });
        }
      }
      if (st.instance === 'Array' && st.schema) {
        totalSubdocArrays++;
        if (!hasArrayCapOpt(st)) {
          uncappedSubdocArrays.push({ model: modelName, path: fullPath });
        }
        scanSchema(modelName, st.schema, fullPath);
      } else if (st.schema) {
        scanSchema(modelName, st.schema, fullPath);
      }
    });
  }

  for (const model of Object.values(M)) {
    if (!model || !model.schema || seen.has(model.modelName)) continue;
    seen.add(model.modelName);
    scanSchema(model.modelName, model.schema);
  }

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({
      totalModels: seen.size,
      totalStringFields,
      unboundedStrings,
      totalSubdocArrays,
      uncappedSubdocArrays
    }, null, 2));
  } else {
    console.log(`Models audited: ${seen.size}`);
    console.log(`String fields: ${totalStringFields} | Missing maxlength: ${unboundedStrings.length}`);
    for (const u of unboundedStrings.slice(0, 40)) {
      console.log(`  [STRING] ${u.model}.${u.path}${u.isArray ? '[]' : ''}`);
    }
    if (unboundedStrings.length > 40) console.log(`  ... and ${unboundedStrings.length - 40} more`);
    console.log(`Subdoc arrays: ${totalSubdocArrays} | Missing cap: ${uncappedSubdocArrays.length}`);
    for (const a of uncappedSubdocArrays.slice(0, 40)) {
      console.log(`  [ARRAY]  ${a.model}.${a.path}`);
    }
    if (uncappedSubdocArrays.length > 40) console.log(`  ... and ${uncappedSubdocArrays.length - 40} more`);
  }

  if (process.argv.includes('--strict') && (unboundedStrings.length > 0 || uncappedSubdocArrays.length > 0)) {
    process.exit(1);
  }
}

const HTTP = new Set(['get','post','put','patch','delete','all']);
const SRC = new Set(['body','query','params','headers','cookies','files','file']);
const SANITIZERS = new Set(['sanitizeToString','sanitizeToObjectId','sanitizeToNumber','sanitizeQuery','sanitizeQueryValue','escapeRegex',
  'parseInt','parseFloat','Number','Boolean','String','sanitizeLogField','encodeURIComponent','isValidObjectId','toObjectIdOrNull','toISTDateString',
  'Date','ObjectId','normalizeYearRange','toBatchTrackId','isValidDriveUrl','isValidDriveFileId','stringify','escapeHtml','cleanStr','toStr','safeStr','clampInt','toInt','toNumber']);
const COERCE_METHODS = new Set(['trim','toLowerCase','toUpperCase','toString','substring','substr','slice','padStart','padEnd','replace','replaceAll','charAt','startsWith','endsWith','includes','test','toFixed','localeCompare','normalize','length']);
const MONGO = { find:'filter', findOne:'filter', findById:'id', findByIdAndUpdate:'id+update', findOneAndUpdate:'filter+update', findOneAndReplace:'filter+update',
  findOneAndDelete:'filter', findByIdAndDelete:'id', findByIdAndRemove:'id', updateOne:'filter+update', updateMany:'filter+update', replaceOne:'filter+update',
  deleteOne:'filter', deleteMany:'filter', countDocuments:'filter', exists:'filter', distinct:'distinct', aggregate:'pipeline', create:'create', insertMany:'create', bulkWrite:'bulk', where:'filter', sort:'sort', select:'select', populate:'populate' };
const SKIP_CALLS = new Set(['log','warn','error','info','debug','logAction','json','send','status','push','sendError','stringify']);

function srcOf(n){ // req.body / req.query ... (handles optional chaining)
  if (!n) return null;
  if (n.type==='ChainExpression') n=n.expression;
  if (n.type==='MemberExpression' && !n.computed && n.object.type==='Identifier' && n.object.name==='req' && SRC.has(n.property.name)) return n.property.name;
  return null;
}
function fieldOf(n){ // req.body.x -> ['body','x']
  if (n.type==='ChainExpression') n=n.expression;
  if (n.type==='MemberExpression'){ const s=srcOf(n.object); if (s) return [s, n.computed ? '[computed]' : n.property.name]; }
  return null;
}
function calleeName(c){ if(!c) return ''; if(c.type==='ChainExpression') c=c.expression;
  if (c.type==='Identifier') return c.name; if (c.type==='MemberExpression' && !c.computed) return c.property.name; return ''; }
function rootIdent(n){ while(n){ if(n.type==='ChainExpression') n=n.expression; if(n.type==='Identifier') return n.name; if(n.type==='MemberExpression') n=n.object; else return null; } return null; }

// Does expression carry raw (unsanitised) client input? Returns list of {src, field} reasons.
function rawTaint(node, T, out=[]){
  const P = T.__P || new Map();
  if (!node) return out;
  switch(node.type){
    case 'ChainExpression': return rawTaint(node.expression, T, out);
    case 'Identifier': if (T.has(node.name)) out.push(...T.get(node.name)); else if (T.__P) { for (const [k,v] of T.__P) if (k.startsWith(node.name+'.')) { out.push(...v); break; } } return out;
    case 'MemberExpression': {
      const f=fieldOf(node); if (f){ out.push({src:f[0], field:f[1]}); return out; }
      const s=srcOf(node); if (s){ out.push({src:s, field:'*'}); return out; }
      if (!node.computed && node.property.name==='length') return out;
      if (!node.computed && node.object.type==='Identifier' && !T.has(node.object.name)) { const k=node.object.name+'.'+node.property.name; if (P.has(k)) out.push(...P.get(k)); return out; }
      rawTaint(node.object, T, out); return out;
    }
    case 'CallExpression': {
      const nm=calleeName(node.callee);
      if (SANITIZERS.has(nm)) return out;
      if (node.callee.type==='MemberExpression' || (node.callee.type==='ChainExpression')){
        const ce = node.callee.type==='ChainExpression'? node.callee.expression : node.callee;
        if (ce.type==='MemberExpression' && !ce.computed && COERCE_METHODS.has(ce.property.name)) return out; // string method: result is a string or it threw
        if (ce.type==='MemberExpression' && !ce.computed && ['map','filter','slice','concat','flat','reduce'].includes(ce.property.name)) { rawTaint(ce.object,T,out); return out; }
        if (ce.type==='MemberExpression' && !ce.computed && ['keys','isArray','some','every','indexOf','has','get','findIndex','join','toISOString','getTime'].includes(ce.property.name)) return out;
      }
      return out; // other calls: result not treated as tainted (conservative-low; reported separately when whole input is passed)
    }
    case 'NewExpression': if (calleeName(node.callee)==='Date' || calleeName(node.callee)==='ObjectId') return out; return out;
    case 'ConditionalExpression': {
      let guarded=false; walk.simple(node.test,{UnaryExpression(u){ if(u.operator==='typeof') guarded=true; }, CallExpression(c){ if(['isValidObjectId','isValid','isArray','sanitizeToObjectId','sanitizeToString','isInteger','isFinite'].includes(calleeName(c.callee))) guarded=true; }});
      if (guarded) return out; rawTaint(node.consequent,T,out); rawTaint(node.alternate,T,out); return out; }
    case 'LogicalExpression': rawTaint(node.left,T,out); rawTaint(node.right,T,out); return out;
    case 'BinaryExpression': return out; // comparison / concatenation -> boolean / string
    case 'TemplateLiteral': return out;
    case 'UnaryExpression': return out;
    case 'AwaitExpression': return rawTaint(node.argument,T,out);
    case 'ObjectExpression': for (const p of node.properties){ if (p.type==='SpreadElement') rawTaint(p.argument,T,out); else rawTaint(p.value,T,out); } return out;
    case 'ArrayExpression': for (const e of node.elements) if (e) rawTaint(e.type==='SpreadElement'?e.argument:e,T,out); return out;
    case 'AssignmentExpression': return rawTaint(node.right,T,out);
    case 'SequenceExpression': return rawTaint(node.expressions[node.expressions.length-1],T,out);
    default: return out;
  }
}
const line = (src, pos) => src.slice(0,pos).split('\n').length;

function analyseHandler(fn, src, file){
  const T = new Map();               // name -> [{src, field}]
  T.__P = new Map();                 // 'obj.prop' -> [{src, field}] (property-level taint)
  const guarded = new Set();
  const fields = { body:new Set(), query:new Set(), params:new Set(), headers:new Set(), cookies:new Set(), files:new Set(), file:new Set() };
  const flags = [];
  const add = (kind, node, detail) => flags.push({ kind, line: line(src,node.start), detail });
  let usesSanitizer=false, usesValidatorFn=false;

  // collect field reads
  walk.full(fn.body, n => {
    const f = (n.type==='MemberExpression') ? fieldOf(n) : null; if (f) fields[f[0]].add(f[1]);
    if (n.type==='VariableDeclarator' && n.id.type==='ObjectPattern' && srcOf(n.init && n.init.type==='LogicalExpression' ? n.init.left : n.init)) {
      const s = srcOf(n.init.type==='LogicalExpression'? n.init.left : n.init);
      for (const p of n.id.properties) if (p.type==='Property') fields[s].add(p.key.name || p.key.value || '?'); else fields[s].add('...rest');
    }
    if (n.type==='CallExpression'){ const nm=calleeName(n.callee); if (/^sanitize|^escapeRegex$/.test(nm)) usesSanitizer=true; if (/^(validate|assert|check|parse)[A-Z]/.test(nm) && n.arguments.some(a=>srcOf(a))) usesValidatorFn=true; }
  });
  // statement guards: if (typeof x ...) return / if (!isValidObjectId(x)) return
  walk.simple(fn.body, { IfStatement(s){
    let names=[]; walk.simple(s.test,{ UnaryExpression(u){ if(u.operator==='typeof' && u.argument.type==='Identifier') names.push(u.argument.name); },
      CallExpression(c){ if(['isValidObjectId','isValid','isArray','sanitizeToObjectId','isInteger','isFinite','test'].includes(calleeName(c.callee))) for(const a of c.arguments) if(a.type==='Identifier') names.push(a.name); } });
    let returns=false; walk.simple(s.consequent,{ ReturnStatement(){ returns=true; }, ThrowStatement(){ returns=true; } });
    if (returns) names.forEach(x=>guarded.add(x));
  }});

  // taint propagation to fixpoint
  const assigns=[];
  walk.full(fn.body, n => { if (n.type==='VariableDeclarator' && n.init) assigns.push({id:n.id, init:n.init, n}); if (n.type==='AssignmentExpression') assigns.push({id:n.left, init:n.right, n, op:n.operator}); });
  for (let it=0; it<5; it++){
    let changed=false;
    for (const a of assigns){
      const set = (name, reasons) => { if (!name || guarded.has(name) || !reasons.length) return; const cur=T.get(name)||[]; if (cur.length===0){ T.set(name, reasons.slice(0,4)); changed=true; } };
      const initSrc = srcOf(a.init) || (a.init.type==='LogicalExpression' && srcOf(a.init.left));
      if (a.id.type==='ObjectPattern'){
        const fromT = a.init.type==='Identifier' && T.has(a.init.name);
        if (initSrc || fromT){
          for (const p of a.id.properties){ const local = p.type==='Property' ? (p.value.type==='AssignmentPattern'? p.value.left.name : p.value.name) : p.argument.name;
            set(local, [{src: initSrc || T.get(a.init.name)[0].src, field: p.type==='Property' ? (p.key.name||p.key.value) : '...rest'}]); }
        }
        continue;
      }
      const r = rawTaint(a.init, T);
      if (a.id.type==='Identifier') set(a.id.name, r);
      else if (a.id.type==='MemberExpression'){ const base=rootIdent(a.id);
        if (base && base!=='req' && base!=='res' && r.length){
          if (a.id.object.type==='Identifier' && !a.id.computed){ const k=base+'.'+a.id.property.name; if (!T.__P.has(k)) { T.__P.set(k, r.slice(0,4)); changed=true; } }
          else set(base, r); }
        if (a.id.computed && rawTaint(a.id.property, T).length && base!=='req') { set(base, rawTaint(a.id.property,T)); } }
    }
    if (!changed) break;
  }

  // sinks
  walk.full(fn.body, n => {
    if (n.type==='CallExpression'){
      const nm = calleeName(n.callee);
      // Mongo calls
      if (MONGO[nm] && n.callee.type!=='Identifier' && !(n.arguments[0] && /Function/.test(n.arguments[0].type))){
        const role = MONGO[nm]; const args=n.arguments;
        const check = (i, label) => { if (!args[i]) return; const r=rawTaint(args[i], T); if (r.length) add('mongo-'+label, n, nm+'('+[...new Set(r.map(x=>x.src+'.'+x.field))].join(', ')+')'); };
        if (role==='filter') check(0,'filter'); else if (role==='id') check(0,'id');
        else if (role==='id+update'){ check(0,'id'); check(1,'update'); }
        else if (role==='filter+update'){ check(0,'filter'); check(1,'update'); }
        else if (role==='distinct'){ check(1,'filter'); } else if (role==='pipeline') check(0,'pipeline');
        else if (role==='create') check(0,'create'); else if (role==='bulk') check(0,'update');
        else if (role==='sort' || role==='select' || role==='populate') check(0, role);
      }
      // whole input object handed to a function
      if (!SKIP_CALLS.has(nm) && !SANITIZERS.has(nm) && !/^sanitize/.test(nm)) for (const a of n.arguments){ const s=srcOf(a) || (a.type==='LogicalExpression' && srcOf(a.left)); if (s && (s==='body'||s==='query')) add('whole-'+s+'-to-fn', n, nm+'(req.'+s+')'); }
      if (nm==='assign' && n.arguments.slice(1).some(a=>srcOf(a)==='body' || (a.type==='Identifier' && T.has(a.name) && T.get(a.name).some(x=>x.field==='*')))) add('object-assign-body', n, 'Object.assign(..., req.body)');
      if (nm==='parse' && calleeName(n.callee)==='parse' && n.callee.type==='MemberExpression' && n.callee.object.name==='JSON' && rawTaint(n.arguments[0],T).length) add('json-parse-input', n, 'JSON.parse(client value)');
      if (['sendFile','download','attachment','redirect','setHeader','set','header'].includes(nm) && n.callee.type==='MemberExpression' && rootIdent(n.callee)==='res' && n.arguments.some(a=>rawTaint(a,T).length)) add('res-'+nm, n, 'res.'+nm+'(client value)');
      if (['join','resolve','readFile','readFileSync','createReadStream','writeFile','writeFileSync','unlink','unlinkSync','existsSync','stat','statSync'].includes(nm) && ['path','fs','fsp'].includes(rootIdent(n.callee)) && n.arguments.some(a=>rawTaint(a,T).length)) add('fs-path', n, rootIdent(n.callee)+'.'+nm+'(client value)');
      if (['exec','execSync','spawn','execFile'].includes(nm) && n.arguments.some(a=>rawTaint(a,T).length)) add('child-process', n, nm+'(client value)');
      if (['limit','skip'].includes(nm) && n.callee.type==='MemberExpression' && n.arguments[0] && rawTaint(n.arguments[0],T).length) add('mongo-'+nm, n, nm+'(client value)');
    }
    if (n.type==='NewExpression' && calleeName(n.callee)==='RegExp' && n.arguments[0]){
      const a=n.arguments[0]; const r=rawTaint(a,T);
      let esc=false; walk.simple(a,{CallExpression(c){ if(/escape/i.test(calleeName(c.callee))) esc=true; }});
      // template/concat with tainted var
      let tv=[]; walk.simple(a,{Identifier(id){ if(T.has(id.name)) tv.push(id.name); }, MemberExpression(m){ const f=fieldOf(m); if(f) tv.push('req.'+f.join('.')); }});
      if (!esc && (r.length || tv.length)) add('regex-unescaped', n, 'new RegExp(client value: '+[...new Set(tv.concat(r.map(x=>x.src+'.'+x.field)))].join(', ')+')');
    }
    if (n.type==='SpreadElement' || (n.type==='Property' && false)){} 
    if (n.type==='ObjectExpression') for (const p of n.properties){ if (p.type==='SpreadElement'){ const s=srcOf(p.argument)||(p.argument.type==='LogicalExpression'&&srcOf(p.argument.left)); if (s==='body'||s==='query') add('spread-'+s, p, '{ ...req.'+s+' }'); }
      if (p.type==='Property' && p.computed && rawTaint(p.key,T).length) add('client-key', p, 'computed key from client value'); }
    if (n.type==='AssignmentExpression' && n.left.type==='MemberExpression' && n.left.computed && rawTaint(n.left.property,T).length && rootIdent(n.left)!=='req') add('client-key', n, 'obj[client value] = ...');
    if (n.type==='ForInStatement' && (srcOf(n.right) || (n.right.type==='Identifier' && T.has(n.right.name)))) add('iterate-client-keys', n, 'for...in over client object');
    if (n.type==='CallExpression' && ['keys','entries'].includes(calleeName(n.callee)) && n.callee.type==='MemberExpression' && n.callee.object.name==='Object' && n.arguments[0] && (srcOf(n.arguments[0])==='body'||srcOf(n.arguments[0])==='query')) add('iterate-client-keys', n, 'Object.'+calleeName(n.callee)+'(req.'+srcOf(n.arguments[0])+')');
  });
  // dedupe flags
  const seen=new Set(); const ff=flags.filter(f=>{ const k=f.kind+f.line+f.detail; if(seen.has(k)) return false; seen.add(k); return true; });
  const out={}; for (const k of Object.keys(fields)) out[k]=[...fields[k]];
  return { fields: out, flags: ff, usesSanitizer, usesValidatorFn };
}

function listFiles(d){ return fs.readdirSync(d,{withFileTypes:true}).flatMap(e=> e.isDirectory()? listFiles(path.join(d,e.name)) : e.name.endsWith('.js')? [path.join(d,e.name)] : []); }
// mount prefixes from routes/index.js
const idx = fs.readFileSync(path.join(root,'routes/index.js'),'utf8');
const reqMap={}; for (const m of idx.matchAll(/const (\w+)\s*=\s*require\('\.\/([^']+)'\)/g)) reqMap[m[1]]=m[2].replace(/\.js$/,'');
const mount={}; for (const m of idx.matchAll(/router\.use\('([^']+)',\s*([^)]*)\)/g)){ for (const v of m[2].split(',').map(s=>s.trim())) if (reqMap[v]) (mount[reqMap[v]] ||= []).push(m[1]); }

const routes=[], parseErrors=[];
for (const file of listFiles(path.join(root,'routes'))){
  const rel = path.relative(root,file).replace(/\\/g,'/'); const src=fs.readFileSync(file,'utf8'); let ast;
  try { ast = acorn.parse(src,{ecmaVersion:'latest', sourceType:'script', allowHashBang:true, allowReturnOutsideFunction:true, allowAwaitOutsideFunction:true}); }
  catch(e){ try { ast = acorn.parse(src,{ecmaVersion:'latest', sourceType:'module', allowHashBang:true}); } catch(e2){ parseErrors.push(rel+': '+e.message); continue; } }
  const fileUse=[]; // router.use(mw)
  walk.simple(ast,{ CallExpression(c){ if (c.callee.type==='MemberExpression' && !c.callee.computed && c.callee.property.name==='use' && c.arguments[0] && c.arguments[0].type!=='Literal') fileUse.push(...c.arguments.map(a=>calleeName(a.type==='CallExpression'?a.callee:a) || a.type)); } });
  const key = rel.replace(/^routes\//,'').replace(/\.js$/,'');
  walk.simple(ast,{ CallExpression(c){
    if (c.callee.type!=='MemberExpression' || c.callee.computed || !HTTP.has(c.callee.property.name)) return;
    const p=c.arguments[0]; if (!p || !(p.type==='Literal' && typeof p.value==='string')) return;
    const unwrapFn = a => (a && a.type==='CallExpression' && calleeName(a.callee)==='asyncHandler' && a.arguments[0] && /Function/.test(a.arguments[0].type)) ? a.arguments[0] : (/Function/.test(a.type) ? a : null);
    const fns=c.arguments.slice(1).map(unwrapFn).filter(Boolean); if (!fns.length) return;
    const mws=c.arguments.slice(1).filter(a=>!unwrapFn(a)).map(a=> a.type==='CallExpression'? calleeName(a.callee)+'()' : (calleeName(a)||a.type));
    const h = fns[fns.length-1]; const r = analyseHandler(h, src, rel);
    const prefix = (mount[key]||mount[key.replace(/\/index$/,'')]||['?'])[0];
    routes.push({ file: rel, line: line(src,c.start), method: c.callee.property.name.toUpperCase(), path: '/api'+prefix+(p.value==='/'?'':p.value), middleware: mws, fileUse: [...new Set(fileUse)], ...r });
  }});
}
fs.writeFileSync(path.join(outDir,'routes.json'), JSON.stringify({routes, parseErrors, mount}, null, 1));
const kinds={}; for (const r of routes) for (const f of r.flags) { kinds[f.kind] ||= {count:0, routes:new Set()}; kinds[f.kind].count++; kinds[f.kind].routes.add(r.file+':'+r.line); }
console.log('routes analysed', routes.length, 'parse errors', parseErrors.length, parseErrors.slice(0,5));
console.log('flag kinds:'); for (const [k,v] of Object.entries(kinds).sort((a,b)=>b[1].count-a[1].count)) console.log(' ', k.padEnd(24), v.count, 'sites in', v.routes.size, 'routes');
console.log('routes with >=1 flag:', routes.filter(r=>r.flags.length).length);
console.log('write routes:', routes.filter(r=>r.method!=='GET').length, ' write routes reading body:', routes.filter(r=>r.method!=='GET' && r.fields.body.length).length);
console.log('routes using any sanitizer:', routes.filter(r=>r.usesSanitizer).length);
