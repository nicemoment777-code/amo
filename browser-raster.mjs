import {execFile} from 'node:child_process';import {promisify} from 'node:util';
const execute=promisify(execFile);
export async function rasterBrowserPdf(folder){
 try{await execute('/usr/bin/python3',[new URL('./ops/browser_raster.py',import.meta.url).pathname,folder],{timeout:600000,maxBuffer:1024});}
 catch{throw Error('Не удалось подготовить страницы для автоматической печати. Отправка не выполнялась.');}
}
export function printDocument(id,pages){
 const styles=pages.map((page,index)=>`@page page${index}{size:${page.widthMm}mm ${page.heightMm}mm;margin:0}.page${index}{page:page${index};width:${page.widthMm}mm;height:${page.heightMm}mm}`).join('');
 const images=pages.map((page,index)=>`<section class="sheet page${index}"><img src="/api/browser/print-jobs/${id}/page/${index}" width="${Math.round(page.widthMm*203/25.4)}" height="${Math.round(page.heightMm*203/25.4)}" alt="Этикетка ${index+1}"></section>`).join('');
 return {html:`<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Snowbrick — печать этикеток</title><link rel="stylesheet" href="/api/browser/print-jobs/${id}/print-css"><script src="/silent-print.js" defer></script></head><body data-job="${id}">${images}</body></html>`,css:`html,body{margin:0;padding:0}*{box-sizing:border-box}.sheet{margin:0;break-after:page;overflow:hidden}.sheet:last-child{break-after:auto}.sheet img{display:block;width:100%;height:100%}@media screen{body{background:#ddd}.sheet{margin:8px auto;background:white}}@media print{body{background:white}}${styles}`};
}
