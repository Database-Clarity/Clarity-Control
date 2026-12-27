let t=null;function r(e,n){t={data:e,pending:n}}function l(e,n,a){return t?.data!==e?!1:!t.pending.get(n)?.has(a)}export{r,l as t};
