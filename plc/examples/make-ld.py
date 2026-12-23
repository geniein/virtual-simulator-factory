from pathlib import Path
import re
import xml.etree.ElementTree as ET
from xml.etree.ElementTree import SubElement as add
p=Path(__file__).with_name('TR01.st')
src=p.read_text()
root=ET.Element('project',xmlns='http://www.plcopen.org/xml/tc6_0201')
add(root,'fileHeader',companyName='VSF',productName='VSF',productVersion='1',creationDateTime='2026-12-22T00:00:00')
info=add(root,'contentHeader',name='TR01')
coord=add(info,'coordinateInfo')
for lang in ('fbd','ld','sfc'):
    add(add(coord,lang),'scaling',x='1',y='1')
types=add(root,'types')
add(types,'dataTypes')
pou=add(add(types,'pous'),'pou',name='TR01',pouType='program')
vs=add(add(pou,'interface'),'localVars')
for name,address in re.findall(r'(\w+) AT (\S+) : BOOL',src):
    add(add(add(vs,'variable',name=name,address=address),'type'),'BOOL')
body=add(add(pou,'body'),'LD')
uid=0
for row,(out,expression) in enumerate(re.findall(r'(\w+) := (.*?);',src)):
    terms=expression.split(' AND ')
    for col in range(len(terms)+3):
        uid+=1
        kind='leftPowerRail' if col==0 else 'contact' if col<=len(terms) else 'coil' if col==len(terms)+1 else 'rightPowerRail'
        node=add(body,kind,localId=str(uid),width='40',height='40')
        add(node,'position',x=str(15+col*135),y=str(50+row*85))
        if col:
            port=add(node,'connectionPointIn')
            add(port,'relPosition',x='0',y='20')
            add(port,'connection',refLocalId=str(uid-1))
        if kind!='rightPowerRail':
            add(add(node,'connectionPointOut'),'relPosition',x='40',y='20')
        if kind in ('contact','coil'):
            label=terms[col-1] if kind=='contact' else out
            node.set('negated',str(label.startswith('NOT ')).lower())
            add(node,'variable').text=label.split()[-1]
add(add(root,'instances'),'configurations')
ET.indent(root)
ET.ElementTree(root).write(p.with_suffix('.xml'),encoding='utf-8',xml_declaration=True)
