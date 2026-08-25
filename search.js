"use strict";
const SearchEngine=(()=>{
  const FUZZY_MIN_HITS=30;

  function fold(text){return String(text??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()}
  function tokens(text){return String(text??"").replace(/([a-z\d])([A-Z])/g,"$1 $2").split(/[^a-zA-Z\d+]+/).filter(Boolean).map(fold)}

  function prepare(app){
    app._nL=fold(app.name);
    app._nT=tokens(app.name);
    app._pL=app.package.toLowerCase();
    app._pSeg=tokens(app.package);
    app._sL=fold(app.summary);
    app._sT=app.summary?tokens(app.summary):[];
    app._rL=fold(app.repoPath);
    app._rSeg=app.repoPath?tokens(app.repoPath):[];
    app._cL=fold(app.categories.join(" "));
    app._cT=app.categories.length?tokens(app.categories.join(" ")):[];
    app._nC=app._nL.replace(/[^a-z\d+]/g,"");
    app._hay=[app._nL,app._pL,app._sL,app._rL,app._cL].filter(Boolean).join(" ");
    app._dL=null;
    return app;
  }
  function setDescription(app,text){
    if(!text||!String(text).trim())return;
    app._dL=fold(text);
  }

  function parse(query){
    const source=String(query??"");
    const phrases=[];
    const remainder=source.replace(/"([^"]+)"/g,(_,phrase)=>{const folded=fold(phrase).trim();if(folded)phrases.push(folded);return" "});
    const terms=fold(remainder).split(/[\s._-]+/).filter(term=>term&&term.length<=32);
    return{raw:fold(source).replace(/\s+/g," ").trim(),terms,phrases,ctx:null};
  }

  function editDistanceWithin(a,b,max){
    if(Math.abs(a.length-b.length)>max)return false;
    if(a===b)return true;
    if(!max)return false;
    let prevPrev=new Array(b.length+1),previous=new Array(b.length+1),current=new Array(b.length+1);
    for(let column=0;column<=b.length;column++)previous[column]=column;
    for(let row=1;row<=a.length;row++){
      current[0]=row;
      let rowBest=row;
      const charA=a.charCodeAt(row-1);
      for(let column=1;column<=b.length;column++){
        const substitution=previous[column-1]+(charA===b.charCodeAt(column-1)?0:1);
        let value=Math.min(previous[column]+1,current[column-1]+1,substitution);
        if(prevPrev&&row>1&&column>1&&charA===b.charCodeAt(column-2)&&a.charCodeAt(row-2)===b.charCodeAt(column-1)){
          const transposed=prevPrev[column-2]+1;
          if(transposed<value)value=transposed;
        }
        current[column]=value;
        if(value<rowBest)rowBest=value;
      }
      if(rowBest>max)return false;
      const swap=prevPrev;prevPrev=previous;previous=current;current=swap;
    }
    return previous[b.length]<=max;
  }

  function isSubsequence(term,token){
    let index=0;
    for(let position=0;position<token.length&&index<term.length;position++)if(token[position]===term[index])index++;
    return index===term.length;
  }

  function allowedDistance(length){return length>=7?2:length>=3?1:0}

  function termContexts(parsed){
    if(!parsed.ctx)parsed.ctx=parsed.terms.map(term=>{
      const chars=new Set();
      for(const character of term)chars.add(character);
      return{term,length:term.length,max:allowedDistance(term.length),chars};
    });
    return parsed.ctx;
  }

  function sharesCharacter(ctx,token){
    for(let index=0;index<token.length;index++)if(ctx.chars.has(token[index]))return true;
    return false;
  }

  function anyTokenWithin(ctx,list){
    const max=ctx.max;
    if(!list||!max)return false;
    for(const token of list){
      if(Math.abs(token.length-ctx.length)>max||!sharesCharacter(ctx,token))continue;
      if(editDistanceWithin(ctx.term,token,max))return true;
    }
    return false;
  }

  function scoreTerm(app,ctx,fuzzy){
    const term=ctx.term;
    const length=ctx.length;
    const max=ctx.max;
    let best=-1,inName=false;
    const bump=(value,isName)=>{if(value!=null&&value>best){best=value;inName=isName}};

    if(app._nL===term)bump(100,true);
    else{
      if(app._nL.startsWith(term))bump(90,true);
      for(const token of app._nT){
        if(token===term){bump(86,true);break}
        if(length>=2&&token.startsWith(term))bump(78,true);
      }
      if(best<62&&length>=2&&app._nL.includes(term))bump(62,true);
      if(fuzzy&&best<26&&max){
        const compact=app._nC||app._nL;
        let hit=anyTokenWithin(ctx,app._nT)||(length>=6&&sharesCharacter(ctx,compact)&&editDistanceWithin(term,compact,max===2?2:1));
        if(hit)bump(38-(max>=2?6:0),true);
        else if(length>=3){
          for(const token of app._nT)if(token.length>length&&isSubsequence(term,token)){bump(26,true);break}
          if(best<26&&compact.length>length&&isSubsequence(term,compact))bump(24,true);
        }
      }
    }

    if(app._pL===term)bump(84,false);
    else{
      for(const segment of app._pSeg){
        if(segment===term){bump(74,false);break}
        if(length>=2&&segment.startsWith(term))bump(60,false);
      }
      if(best<48&&length>=2&&app._pL.includes(term))bump(48,false);
      if(fuzzy&&best<24&&max&&anyTokenWithin(ctx,app._pSeg))bump(30-(max>=2?6:0),false);
    }

    {
      for(const segment of app._rSeg){
        if(segment===term){bump(64,false);break}
        if(length>=2&&segment.startsWith(term))bump(52,false);
      }
      if(best<40&&length>=2&&app._rL.includes(term))bump(40,false);
      if(fuzzy&&best<16&&max&&anyTokenWithin(ctx,app._rSeg))bump(22-(max>=2?6:0),false);
    }

    {
      for(const token of app._sT){
        if(token===term){bump(58,false);break}
        if(length>=2&&token.startsWith(term))bump(50,false);
      }
      if(best<38&&length>=2&&app._sL.includes(term))bump(38,false);
      if(fuzzy&&best<14&&max&&anyTokenWithin(ctx,app._sT))bump(20-(max>=2?6:0),false);
    }

    if(app._cT.length){
      for(const token of app._cT){
        if(token===term){bump(56,false);break}
        if(length>=2&&token.startsWith(term))bump(46,false);
      }
      if(best<30&&length>=2&&app._cL.includes(term))bump(30,false);
    }

    if(app._dL!==null&&length>=2&&app._dL.includes(term))bump(24,false);

    return best<0?null:{score:best,inName};
  }

  function score(app,parsed,fuzzy){
    let total=0,allInName=parsed.terms.length>0;
    const contexts=termContexts(parsed);
    if(!fuzzy)for(const ctx of contexts){
      const length=ctx.length;
      if(length<2)continue;
      if(!app._hay.includes(ctx.term)&&(app._dL===null||!app._dL.includes(ctx.term)))return null;
    }
    for(const ctx of contexts){
      const match=scoreTerm(app,ctx,fuzzy);
      if(!match)return null;
      total+=match.score;
      if(!match.inName)allInName=false;
    }
    for(const phrase of parsed.phrases){
      if(!(app._hay.includes(phrase)||(app._dL!==null&&app._dL.includes(phrase))))return null;
      total+=20+(app._nL.includes(phrase)?10:0);
    }
    if(parsed.terms.length>1){
      if(allInName)total+=12;
      if(app._nL.includes(parsed.raw))total+=25;
      else if(app._sL.includes(parsed.raw))total+=10;
    }
    if(app.popular!=null)total+=Math.min(8,Math.round(app.popular/125));
    return total;
  }

  function collect(apps,parsed){
    const hits=new Map();
    if(!parsed.terms.length&&!parsed.phrases.length)return hits;
    for(const app of apps){
      if(!app.eligible)continue;
      const value=score(app,parsed,false);
      if(value!=null)hits.set(app,value);
    }
    if(hits.size<FUZZY_MIN_HITS)for(const app of apps){
      if(hits.has(app)||!app.eligible)continue;
      const value=score(app,parsed,true);
      if(value!=null)hits.set(app,value);
    }
    return hits;
  }

  return{FUZZY_MIN_HITS,prepare,setDescription,parse,score,collect};
})();
if(typeof module<"u")module.exports={SearchEngine};
