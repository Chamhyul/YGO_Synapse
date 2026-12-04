'use strict';
const{test}=require('node:test'),assert=require('node:assert/strict'),{encodeCatalogRows}=require('../catalog-wire.cjs');
const decode=wire=>{const visit=row=>!Array.isArray(row)?row:row[0]===-1?row.slice(1).map(visit):Object.fromEntries(wire.schemas[row[0]].map((key,i)=>[key,visit(row[i+1])]));return visit(wire.data);};
test('기존 고정 열 전송의 필드·스키마 발견·값·목록 순서를 그대로 보존한다',()=>{
 const value=[{cid:'7',a:null,z:''},{cid:'8',b:false,z:-1}];
 assert.deepEqual(encodeCatalogRows(value),{format:'schema-rows-v1',schemas:[['cid','a','z'],['cid','b','z']],data:[-1,[0,'7',null,''],[1,'8',false,-1]]});
});
test('같은 첫/끝 필드와 길이로 서명이 충돌해도 서로 다른 스키마를 합치지 않는다',()=>{
 const value=Array.from({length:20},(_,i)=>i%2?{cid:String(i),a:i,z:null}:{cid:String(i),b:'',z:false});
 const encoded=encodeCatalogRows(value);assert.equal(encoded.schemas.length,2);assert.deepEqual(decode(encoded),value);
});
test('빈 객체·빈 목록·중첩·0·음수·null·생략 필드를 JSON과 동일하게 보존한다',()=>{
 const value=[{},[],{omitted:undefined,a:[null,undefined,0,-1,true,'한글'],nested:{locale:'ko'}}];
 assert.deepEqual(decode(encodeCatalogRows(value)),JSON.parse(JSON.stringify(value)));
});
test('임의 필드 이름도 실제 값을 바꾸거나 프로토타입을 오염시키지 않는다',()=>{
 const value=JSON.parse('{"__proto__":{"polluted":true},"a:b":1,"constructor":0}');
 assert.deepEqual(decode(encodeCatalogRows(value)),value);assert.equal({}.polluted,undefined);
});
