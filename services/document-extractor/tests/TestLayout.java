import java.awt.Color;
import java.awt.image.BufferedImage;
import java.util.*;
class TestLayout {
  static void check(boolean value,String name){if(!value)throw new AssertionError(name);}
  static BufferedImage blank(int w,int h){var p=new BufferedImage(w,h,BufferedImage.TYPE_INT_RGB);var g=p.createGraphics();g.setColor(Color.WHITE);g.fillRect(0,0,w,h);g.dispose();return p;}
  static void box(BufferedImage p,int x,int y,int w,int h){var g=p.createGraphics();g.setColor(Color.BLACK);g.fillRect(x,y,w,h);g.dispose();}
  static void merged(int scale){
    var p=blank(600*scale,360*scale);
    box(p,20*scale,20*scale,561*scale,scale);box(p,20*scale,120*scale,561*scale,scale);
    box(p,20*scale,220*scale,561*scale,scale);box(p,20*scale,320*scale,561*scale,scale);
    box(p,20*scale,20*scale,scale,301*scale);box(p,580*scale,20*scale,scale,301*scale);
    box(p,300*scale,120*scale,scale,201*scale);
    var rows=Parser.ruledCells(p,20*scale,20*scale,580*scale,320*scale,
      List.of(20*scale,580*scale),List.of(20*scale,120*scale,220*scale,320*scale));
    check(rows.size()==3,"merged rows scale "+scale);
    check(rows.get(0).size()==1 && rows.get(1).size()==2 && rows.get(2).size()==2,"merged header/body");
    check(rows.get(1).get(0)[2]<rows.get(1).get(1)[0],"cell regions disjoint");
  }
  static void columns(){
    int[] ink=new int[700];
    for(int[] band:List.of(new int[]{20,140},new int[]{260,380},new int[]{500,620}))Arrays.fill(ink,band[0],band[1],10);
    var cols=Parser.columnRegions(ink,20,619);
    check(cols.size()==3,"three columns");check(cols.get(0)[0]==20 && cols.get(2)[1]==620,"reading order");
    Arrays.fill(ink,0);Arrays.fill(ink,20,140,10);Arrays.fill(ink,300,620,10);
    check(Parser.columnRegions(ink,20,619).size()==2,"off-center two columns");
    Arrays.fill(ink,0);for(int x=20;x<620;x++)if(x%50<40)ink[x]=10;
    check(Parser.columnRegions(ink,20,619).isEmpty(),"word gaps are not columns");
  }
  static void borderless(){
    var p=blank(500,400);var cols=List.of(new int[]{20,60},new int[]{220,440});
    for(int y:new int[]{60,160,260})box(p,20,y,40,18);
    box(p,220,60,160,18);box(p,220,160,220,18);
    box(p,220,240,180,18);box(p,220,280,180,18);
    var rows=Parser.borderlessCells(p,cols,60,298);
    check(rows.size()==3 && rows.get(2).size()==2,"short-label form");
    check(rows.get(2).get(1)[1]<240 && rows.get(2).get(1)[3]>=298,"multiline value preserved");
    check(Parser.borderlessCells(p,List.of(new int[]{20,180},new int[]{220,440}),60,298).isEmpty(),"balanced prose not table");
    var nonaligned=blank(500,400);for(int y:new int[]{60,160,260})box(nonaligned,20,y,40,18);
    box(nonaligned,220,100,220,18);box(nonaligned,220,200,220,18);box(nonaligned,220,300,220,18);
    check(Parser.borderlessCells(nonaligned,cols,60,318).isEmpty(),"nonaligned content not table");
    var crowded=blank(500,400);for(int y=10;y<300;y+=30){box(crowded,20,y,40,12);box(crowded,220,y,220,12);}
    check(Parser.borderlessCells(crowded,cols,10,292).isEmpty(),"cell cap");
  }
  public static void main(String[] args){merged(1);merged(2);columns();borderless();System.out.println("layout geometry passed");}
}
