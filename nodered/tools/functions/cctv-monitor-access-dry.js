flow.set("access_preview", {simulated:true, dispatched:false, data:JSON.parse(msg.payload)}, "memoryOnly");
node.status({fill:"blue", shape:"ring", text:"TESTE: sem publicação"});
return null;
